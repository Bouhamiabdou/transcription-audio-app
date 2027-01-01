// Export .docx sans dépendance : un fichier Word est une archive ZIP de fichiers XML.

function crc32(data: Uint8Array): number {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concatU8(...arrays: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

function buildDocxBlob(files: { name: string; content: string }[]): Blob {
  const enc = new TextEncoder();
  const u16 = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
  const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

  const parts: Uint8Array<ArrayBuffer>[] = [];
  const centralDir: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  const now = new Date();
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);

  for (const { name, content } of files) {
    const nameB = enc.encode(name);
    const data = enc.encode(content);
    const crc = crc32(data);

    const local = concatU8(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      u16(20), u16(0), u16(0),
      u16(dosTime), u16(dosDate),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameB.length), u16(0),
      nameB,
    );

    const cd = concatU8(
      new Uint8Array([0x50, 0x4b, 0x01, 0x02]),
      u16(20), u16(20), u16(0), u16(0),
      u16(dosTime), u16(dosDate),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameB.length), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(offset),
      nameB,
    );

    parts.push(local, data);
    centralDir.push(cd);
    offset += local.length + data.length;
  }

  const cdData = concatU8(...centralDir);
  const eocd = concatU8(
    new Uint8Array([0x50, 0x4b, 0x05, 0x06]),
    u16(0), u16(0),
    u16(files.length), u16(files.length),
    u32(cdData.length), u32(offset),
    u16(0),
  );

  return new Blob([...parts, cdData, eocd], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

// ── DOCX export (no npm dependency) ──────────────────────────────────────────

/** Avec un titre choisi, les lignes commençant par « ## » deviennent des intertitres. */
export function exportWord(text: string, filename: string, title?: string) {
  const baseName = filename.replace(/\.[^.]+$/, "");
  // Les caractères de contrôle sont interdits en XML et rendraient le fichier illisible
  const x = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // Sens de lecture de la langue dominante : un nom arabe ne doit pas inverser une phrase française
  const count = (s: string, letters: RegExp) => s.match(letters)?.length ?? 0;
  const isArabic = (s: string) => {
    const arabic = count(s, /[\u0621-\u064A]/g);
    return arabic > 0 && arabic >= count(s, /\p{Script=Latin}/gu);
  };

  const paras = text
    .split(/\n+/)
    .filter((p) => p.trim())
    .map((p) => ({ isHeading: !!title && p.startsWith("## "), p: title ? p.replace(/^## /, "") : p }))
    .map(
      ({ p, isHeading }) => `<w:p><w:pPr>${isHeading ? `<w:keepNext/>` : ""}${isArabic(p) ? "<w:bidi/>" : ""}${isHeading ? `<w:spacing w:before="240" w:after="120"/>` : `<w:spacing w:after="200"/><w:jc w:val="both"/>`}</w:pPr>` +
              `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${isHeading ? "<w:b/><w:bCs/>" : ""}<w:sz w:val="24"/><w:szCs w:val="24"/>${isArabic(p) ? "<w:rtl/>" : ""}</w:rPr>` +
              `<w:t xml:space="preserve">${x(p)}</w:t></w:r></w:p>`
    )
    .join("\n");

  const dateStr = x(new Date().toLocaleString("fr-FR"));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/>${title && isArabic(title) ? "<w:bidi/>" : ""}<w:spacing w:after="200"/></w:pPr>
      <w:r>${title ? `<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/>${isArabic(title) ? "<w:rtl/>" : ""}</w:rPr>` : ""}<w:t>${x(title ?? "Transcription Audio")}</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:spacing w:after="400"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="555555"/><w:sz w:val="18"/></w:rPr>
        <w:t>Généré le ${dateStr} | Application Transcription Audio</w:t>
      </w:r>
    </w:p>
    ${paras}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml"
    ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1"
    Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
    Target="word/document.xml"/>
</Relationships>`;

  const wordRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

  const blob = buildDocxBlob([
    { name: "[Content_Types].xml",          content: contentTypesXml },
    { name: "_rels/.rels",                  content: relsXml },
    { name: "word/document.xml",            content: documentXml },
    { name: "word/_rels/document.xml.rels", content: wordRelsXml },
  ]);

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${baseName}.docx`;
  a.click();
  URL.revokeObjectURL(url);
}
