"use client";

import { Capacitor } from "@capacitor/core";
import { useEffect } from "react";

// Bouton retour d'Android : page précédente, puis mise en arrière-plan depuis la première page.
export default function AndroidBack() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handle = import("@capacitor/app").then(({ App }) =>
      App.addListener("backButton", ({ canGoBack }) => {
        if (canGoBack) window.history.back();
        else void App.minimizeApp();
      }),
    );
    return () => {
      void handle.then((h) => h.remove());
    };
  }, []);
  return null;
}
