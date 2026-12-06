import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SettingsEffects } from "./areas/settings/open.tsx";
import { queryClient } from "./lib/api.ts";
import { DialogProvider } from "./lib/dialog.tsx";
import { ToastProvider } from "./lib/toast.tsx";
import { router } from "./router.tsx";
import { PlatformEffects } from "./shell/platform.tsx";
import "./styles/index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <DialogProvider>
          <SettingsEffects router={router} />
          <PlatformEffects />
          <RouterProvider router={router} />
        </DialogProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
