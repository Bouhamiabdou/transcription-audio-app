import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

/** Fonctions du téléphone, écrites dans android/…/PhonePlugin.java. */
type PhonePlugin = {
  startDictation(options: { language: string }): Promise<void>;
  stopDictation(): Promise<void>;
  print(options: { html: string; name: string }): Promise<void>;
  keepAwake(options: { on: boolean }): Promise<void>;
  addListener(event: "dictationText", listener: (data: { text: string; isFinal: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(event: "dictationEnd", listener: (data: { error?: string }) => void): Promise<PluginListenerHandle>;
};

export const Phone = registerPlugin<PhonePlugin>("Phone");
export const isApp = () => Capacitor.isNativePlatform();

// ─── Dictée ───────────────────────────────────────────────────────────────────

export type DictationEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

/** Partie commune à la dictée du navigateur et à celle du téléphone. */
export type Dictation = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onresult: ((e: DictationEvent) => void) | null;
};

declare global {
  interface Window {
    SpeechRecognition?: new () => Dictation;
    webkitSpeechRecognition?: new () => Dictation;
  }
}

/** La vue web d'Android n'a pas de dictée : celle du téléphone la remplace, avec la même interface. */
class PhoneDictation implements Dictation {
  continuous = true;
  interimResults = true;
  lang = "fr-FR";
  onstart: Dictation["onstart"] = null;
  onend: Dictation["onend"] = null;
  onerror: Dictation["onerror"] = null;
  onresult: Dictation["onresult"] = null;
  private handles: PluginListenerHandle[] = [];

  async start() {
    this.handles = await Promise.all([
      Phone.addListener("dictationText", ({ text, isFinal }) =>
        this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: text } }] })
      ),
      Phone.addListener("dictationEnd", ({ error }) => this.end(error)),
    ]);
    try {
      await Phone.startDictation({ language: this.lang });
      this.onstart?.();
    } catch (err) {
      this.end((err as { code?: string }).code ?? "inconnue");
    }
  }

  stop() {
    void Phone.stopDictation();
  }

  private end(error?: string) {
    this.handles.forEach((handle) => void handle.remove());
    this.handles = [];
    if (error) this.onerror?.({ error });
    this.onend?.();
  }
}

/** Dictée disponible ici, ou undefined. */
export const getDictation = (): (new () => Dictation) | undefined =>
  isApp() ? PhoneDictation : window.SpeechRecognition || window.webkitSpeechRecognition;

// ─── Fichiers ─────────────────────────────────────────────────────────────────

export type OutputFile = { name: string; blob: Blob };

const EXPORT_FOLDER = "exports";
const CHUNK_BYTES = 3 * 1024 * 1024; // multiple de 3, pour que les morceaux en base64 se suivent
let isFolderReady = false;

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** La vue web d'Android ne sait pas télécharger : fichiers écrits dans le cache, puis menu de partage. */
async function share(files: OutputFile[]) {
  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  if (!isFolderReady) {
    // Les exports des lancements précédents ne servent plus
    await Filesystem.rmdir({ path: EXPORT_FOLDER, directory: Directory.Cache, recursive: true }).catch(() => {});
    isFolderReady = true;
  }
  const uris: string[] = [];
  for (const { name, blob } of files) {
    const target = { path: `${EXPORT_FOLDER}/${name.replace(/[\\/:*?"<>|]+/g, "_")}`, directory: Directory.Cache };
    const { uri } = await Filesystem.writeFile({ ...target, data: await toBase64(blob.slice(0, CHUNK_BYTES)), recursive: true });
    for (let start = CHUNK_BYTES; start < blob.size; start += CHUNK_BYTES) {
      await Filesystem.appendFile({ ...target, data: await toBase64(blob.slice(start, start + CHUNK_BYTES)) });
    }
    uris.push(uri);
  }
  try {
    await Share.share({ title: files[0].name, files: uris });
  } catch (err) {
    if (!(err instanceof Error && /cancel/i.test(err.message))) throw err; // menu fermé : ce n'est pas une erreur
  }
}

function download({ name, blob }: OutputFile) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Téléchargement dans un navigateur, menu de partage dans l'application Android. */
export async function deliver(files: OutputFile[]) {
  if (!isApp()) return files.forEach(download);
  try {
    await share(files);
  } catch (err) {
    window.alert(`Le fichier n'a pas pu être préparé : ${err instanceof Error ? err.message : "erreur inconnue"}`);
  }
}
