package ma.bouhami.transcription;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.WindowManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;

/** Ce que la vue web d'Android ne sait pas faire : dicter, imprimer, garder l'écran allumé. */
@CapacitorPlugin(name = "Phone", permissions = @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }))
public class PhonePlugin extends Plugin {

    private static final long MAX_SILENCE_MS = 60_000;
    private static final long RESTART_DELAY_MS = 150;
    private static final long RETRY_DELAY_MS = 500;

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private Intent request;
    private boolean isStopping;
    private long lastSpeech;
    // Services de dictée à essayer dans l'ordre, null étant celui choisi dans les réglages du téléphone
    private final List<ComponentName> services = new ArrayList<>();
    private int attempt;
    private int firstError;
    private WebView printView; // gardée jusqu'à l'impression suivante, sinon Android l'efface trop tôt

    // ─── Dictée ───────────────────────────────────────────────────────────────

    @PluginMethod
    public void startDictation(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "onMicrophoneAnswer");
            return;
        }
        main.post(() -> begin(call));
    }

    @PermissionCallback
    private void onMicrophoneAnswer(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) main.post(() -> begin(call));
        else call.reject("Microphone refusé", "not-allowed");
    }

    private void begin(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("Dictée absente de ce téléphone", "service-not-allowed");
            return;
        }
        release();
        request = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", "fr-FR"))
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        isStopping = false;
        lastSpeech = SystemClock.elapsedRealtime();
        listServices();
        attempt = 0;
        listen();
        call.resolve();
    }

    /** Le service du téléphone, deux fois car il peut être encore occupé, puis les autres, Google d'abord. */
    private void listServices() {
        services.clear();
        services.add(null);
        services.add(null);
        Intent query = new Intent(RecognitionService.SERVICE_INTERFACE);
        for (ResolveInfo found : getContext().getPackageManager().queryIntentServices(query, 0)) {
            ComponentName name = new ComponentName(found.serviceInfo.packageName, found.serviceInfo.name);
            if (name.getPackageName().startsWith("com.google.")) services.add(2, name);
            else services.add(name);
        }
    }

    /** Un objet neuf à chaque écoute : certains téléphones refusent de réutiliser le précédent. */
    private void listen() {
        release();
        ComponentName service = services.get(attempt);
        recognizer = service == null
            ? SpeechRecognizer.createSpeechRecognizer(getContext())
            : SpeechRecognizer.createSpeechRecognizer(getContext(), service);
        recognizer.setRecognitionListener(new Listener(recognizer));
        recognizer.startListening(request);
    }

    private void tryNextService(int error) {
        // L'accès au micro est déjà accordé à l'application : même un refus (9) vient du service lui-même
        if (attempt == 0) firstError = error;
        attempt++;
        if (attempt < services.size()) {
            listenAgain(RETRY_DELAY_MS);
        } else {
            // 12 et 13 : ERROR_LANGUAGE_NOT_SUPPORTED et ERROR_LANGUAGE_UNAVAILABLE
            finish(firstError == 12 || firstError == 13 ? "language-not-supported" : "service " + firstError);
        }
    }

    @PluginMethod
    public void stopDictation(PluginCall call) {
        main.post(() -> {
            stop();
            call.resolve();
        });
    }

    /** Laisse le téléphone rendre la dernière phrase avant de terminer. */
    private void stop() {
        if (recognizer == null || isStopping) return;
        isStopping = true;
        recognizer.stopListening();
        SpeechRecognizer stopped = recognizer;
        main.postDelayed(() -> { if (recognizer == stopped) finish(null); }, 3000);
    }

    /** Android s'arrête à chaque phrase : on relance tant que l'utilisateur n'a pas arrêté. */
    private void listenAgain(long delay) {
        if (isStopping) {
            finish(null);
            return;
        }
        SpeechRecognizer current = recognizer;
        main.postDelayed(() -> {
            if (recognizer != current || current == null) return;
            if (isStopping) finish(null);
            else listen();
        }, delay);
    }

    private void finish(String error) {
        release();
        JSObject data = new JSObject();
        if (error != null) data.put("error", error);
        notifyListeners("dictationEnd", data);
    }

    private void release() {
        SpeechRecognizer old = recognizer;
        recognizer = null;
        if (old != null) old.destroy();
    }

    private void sendText(Bundle results, boolean isFinal) {
        ArrayList<String> found = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (found == null || found.isEmpty() || found.get(0).trim().isEmpty()) return;
        lastSpeech = SystemClock.elapsedRealtime();
        JSObject data = new JSObject();
        data.put("text", found.get(0));
        data.put("isFinal", isFinal);
        notifyListeners("dictationText", data);
    }

    private class Listener implements RecognitionListener {

        private final SpeechRecognizer owner;

        Listener(SpeechRecognizer owner) {
            this.owner = owner;
        }

        @Override
        public void onPartialResults(Bundle results) {
            if (recognizer == owner) sendText(results, false);
        }

        @Override
        public void onResults(Bundle results) {
            if (recognizer != owner) return;
            sendText(results, true);
            listenAgain(RESTART_DELAY_MS);
        }

        @Override
        public void onError(int error) {
            if (recognizer != owner) return;
            if (isStopping) {
                finish(null);
                return;
            }
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                    if (SystemClock.elapsedRealtime() - lastSpeech > MAX_SILENCE_MS) finish("no-speech");
                    else listenAgain(RESTART_DELAY_MS);
                    break;
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                case SpeechRecognizer.ERROR_SERVER:
                    finish("network");
                    break;
                default:
                    tryNextService(error);
            }
        }

        @Override
        public void onReadyForSpeech(Bundle params) {}

        @Override
        public void onBeginningOfSpeech() {}

        @Override
        public void onRmsChanged(float level) {}

        @Override
        public void onBufferReceived(byte[] buffer) {}

        @Override
        public void onEndOfSpeech() {}

        @Override
        public void onEvent(int type, Bundle params) {}
    }

    /** Jamais d'écoute quand l'application n'est plus à l'écran. */
    @Override
    protected void handleOnPause() {
        main.post(this::stop);
    }

    @Override
    protected void handleOnDestroy() {
        release();
    }

    // ─── Impression, dont « Enregistrer au format PDF » ───────────────────────

    @PluginMethod
    public void print(PluginCall call) {
        String html = call.getString("html", "");
        String name = call.getString("name", "document");
        main.post(() -> {
            printView = new WebView(getActivity());
            printView.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager printer = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                        PrintAttributes page = new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build();
                        printer.print(name, view.createPrintDocumentAdapter(name), page);
                        call.resolve();
                    }
                }
            );
            printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }

    // ─── Écran ────────────────────────────────────────────────────────────────

    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean isOn = Boolean.TRUE.equals(call.getBoolean("on", false));
        main.post(() -> {
            if (isOn) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }
}
