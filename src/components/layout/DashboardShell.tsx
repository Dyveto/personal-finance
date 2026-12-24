"use client";

import { useState, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Sidebar } from "@/components/layout/Sidebar";
import { Header } from "@/components/layout/Header";
import { InteractiveDotField } from "@/components/layout/InteractiveDotField";
import { createClient } from "@/lib/supabase/client";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

const RESUME_IDLE_THRESHOLD_MS = 45_000;
const RESUME_COOLDOWN_MS = 15_000;

export function DashboardShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isPendingRefresh, startRefreshTransition] = useTransition();
  const hiddenAtRef = useRef<number | null>(null);
  const lastRecoveryAtRef = useRef<number>(0);
  const isRecoveringRef = useRef<boolean>(false);

  // Recuperación limpia tras suspensión en segundo plano o bfcache en móviles
  useEffect(() => {
    const recoverOnResume = async (forceRefresh = false) => {
      const now = Date.now();
      if (isRecoveringRef.current) return;
      if (now - lastRecoveryAtRef.current < RESUME_COOLDOWN_MS) return;

      const idleDuration = hiddenAtRef.current ? now - hiddenAtRef.current : 0;
      if (!forceRefresh && idleDuration < RESUME_IDLE_THRESHOLD_MS) return;

      isRecoveringRef.current = true;
      lastRecoveryAtRef.current = now;
      hiddenAtRef.current = null;
      document.body.style.overflow = "unset";

      try {
        const supabase = createClient();
        const {
          data: { user },
          error,
        } = await supabase.auth.getUser();

        if (error || !user) {
          router.replace("/login");
          return;
        }

        startRefreshTransition(() => {
          router.refresh();
        });
      } catch {
        // Silencioso: no bloquear la UI si el dispositivo está sin red al despertar
      } finally {
        isRecoveringRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
      } else if (document.visibilityState === "visible") {
        void recoverOnResume(false);
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void recoverOnResume(true);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [router]);

  // Cerrar el drawer con la tecla Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Prevenir scroll en el fondo cuando el menú móvil está abierto
  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => {
      document.body.style.overflow = "unset";
    };
  }, [mobileMenuOpen]);

  return (
    <div className="flex min-h-dvh h-dvh w-full max-w-full bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-[#F8FAFC] overflow-x-clip overflow-y-hidden transition-colors duration-300">
      {/* Sidebar fijo en escritorio */}
      <div className="hidden md:flex md:flex-shrink-0">
        <Sidebar />
      </div>

      {/* Drawer móvil */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 md:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Menú móvil"
        >
          {/* Backdrop con desenfoque */}
          <div
            className="fixed inset-0 bg-slate-900/60 dark:bg-[#0B0F19]/80 backdrop-blur-md transition-opacity"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />

          {/* Contenido del drawer */}
          <div className="relative flex flex-col w-72 max-w-[80vw] h-full min-h-0 pt-[max(12px,env(safe-area-inset-top))] pb-[max(12px,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] bg-white dark:bg-[#131B2E] border-r border-slate-200 dark:border-white/[0.08] shadow-2xl z-10 animate-in slide-in-from-left duration-200">
            {/* Botón de cierre */}
            <div className="absolute top-[max(12px,env(safe-area-inset-top))] right-3 z-20">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMobileMenuOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-xl"
                aria-label="Cerrar menú móvil"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            <Sidebar onNavigate={() => setMobileMenuOpen(false)} className="w-full border-r-0" />
          </div>
        </div>
      )}

      {/* Área principal de contenido */}
      <div className="relative flex flex-col flex-1 min-w-0 overflow-hidden bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-[#F8FAFC] transition-colors duration-300">
        {isPendingRefresh && (
          <div
            aria-hidden="true"
            className="fixed top-0 left-0 right-0 z-50 h-0.5 bg-amber-500 dark:bg-[#D4AF37] animate-pulse"
          />
        )}
        <InteractiveDotField />
        <Header onMenuToggle={() => setMobileMenuOpen(true)} />

        <main className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-clip touch-scroll w-full max-w-full min-w-0 pt-6 md:pt-8 safe-main focus:outline-none">
          <div className="w-full max-w-7xl mx-auto min-w-0 h-auto">{children}</div>
        </main>
      </div>
    </div>
  );
}
