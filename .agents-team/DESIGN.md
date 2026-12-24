# Design System & UI/UX Architecture (DESIGN.md)

Este documento define la guía visual, tipográfica y de interacción aprobada para el sistema de finanzas personales. Su cumplimiento es obligatorio para el **Frontend Agent**.

## 1. Tipografía (Jerarquía y Pesos)
*Se prohíben estrictamente tipografías genéricas (Inter, Roboto, Arial, System Default).*
- **Tipografía Principal (Display & Títulos):** `Plus Jakarta Sans` o `Cabinet Grotesk` (Estimación basada en estilos modernos de alta gama).
- **Tipografía Secundaria (Cuerpo y Datos):** `Outfit` o `Space Grotesk`.
- **Jerarquía:**
  - **H1 (Título de Página / Balance Principal):** `font-size: 2.5rem;` (40px), `font-weight: 700;` (Bold), `line-height: 1.1;`
  - **H2 (Secciones / Tarjetas):** `font-size: 1.5rem;` (24px), `font-weight: 600;` (SemiBold).
  - **Body (Textos descriptivos):** `font-size: 0.9375rem;` (15px), `font-weight: 400;` (Regular).
  - **Caption / Etiquetas Financieras:** `font-size: 0.8125rem;` (13px), `font-weight: 500;` (Medium), `letter-spacing: 0.05em;`

## 2. Paleta de Colores (HEX Codes)
*Prohibido usar degradados morados sobre fondo blanco.* Se prioriza una atmósfera oscura, profunda y sofisticada mediante contrastes marcados.
- **Fondo General (Atmósfera y Profundidad):** `#0B0F19` (Azul medianoche profundo con superposiciones de iluminación CSS radiales).
- **Superficies / Tarjetas (Cards sin sombras genéricas):** `#131B2E` con borde sutil de separación (`1px solid rgba(255, 255, 255, 0.08)`).
- **Acento Primario (Vibrante / Acciones Clave):** `#8B5CF6` (Violeta eléctrico puro para elementos interactivos destacados).
- **Color de Éxito / Ingresos:** `#10B981` (Esmeralda profundo).
- **Color de Alerta / Gastos / Deuda:** `#F43F5E` (Rosa coral / carmesí).
- **Texto Principal:** `#F8FAFC` (Blanco pizarra).
- **Texto Secundario / Inactivo:** `#94A3B8` (Gris pizarra medio).

## 3. Espaciado y Radios de Borde (Border-Radius)
- **Sistema de Espaciado (Grid / Padding / Gap):** Basado en escala de 4px (`p-2 = 8px`, `p-4 = 16px`, `p-6 = 24px`, `p-8 = 32px`).
- **Radios de Borde (Estructuras modulares):**
  - **Tarjetas Principales y Contenedores (Cards):** `border-radius: 1rem;` (16px).
  - **Botones e Inputs:** `border-radius: 0.75rem;` (12px).
  - **Badges y Etiquetas Pequeñas:** `border-radius: 9999px;` (Píldora completa).

## 4. Animaciones y Micro-interacciones
- **Revelados Escalonados:** Uso obligatorio de retardos en cascada (`animation-delay: 100ms`, `200ms`, `300ms`) para tarjetas y gráficos en la carga inicial del Dashboard.
- **Transiciones:** `transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);` para efectos hover fluidos sin saltos bruscos.
- **Widgets Editables (Drag & Drop):** Soporte estructurado para reorganizar paneles del dashboard de acuerdo con las prioridades del usuario y el tamaño del viewport.

## 5. Contrato Visual & Safari/iOS

### 5.1 Tokens de Modo Día y Modo Oscuro (Contraste Legible)
| Token | Modo Día (`light`) | Modo Oscuro (`dark`) | Uso |
|---|---|---|---|
| Fondo base | `#F8FAFC` | `#0B0F19` | `html` / `body` / viewport |
| Superficie / Card | `#FFFFFF` | `#131B2E` | Tarjetas, modales, popovers |
| Borde sutil | `#E2E8F0` | `rgba(255, 255, 255, 0.08)` | Separadores y bordes de cards/inputs |
| Texto principal | `#0F172A` | `#F8FAFC` | Títulos, montos y labels clave |
| Texto secundario | `#475569` | `#94A3B8` / `#CBD5E1` | Descripciones y ayudas (sin bajar contraste) |
| Acento primario | `#A16207` / `#D97706` | `#D4AF37` | CTAs, foco activo y selección |
| Éxito / Ingreso | `#10B981` | `#10B981` | Ingresos, estados pagados/positivos |
| Error / Gasto / Deuda | `#F43F5E` | `#F43F5E` | Egresos, deuda y validaciones de error |

### 5.2 Tipografía Móvil Mínima (Anti Auto-Zoom iOS Safari) & Targets Táctiles
- Diseño **mobile-first moderno y cómodo**: cuerpo base `text-sm` (14px), títulos de modal `text-xl`, subtítulos `text-sm`, labels `text-sm font-medium`, y ayudas/notas mínimo `text-xs` (12px). **Prohibidos los micro-textos por debajo de `12px`** salvo badges muy puntuales.
- Todo `<input>`, `<select>`, `<textarea>`, botón principal y disparador editable debe mantener `font-size >= 16px` (`text-base` en móvil) para impedir el auto-zoom forzado de Safari/iOS y Android Chrome.
- **Targets táctiles cómodos:** botones, enlaces interactivos y controles de formulario con altura/área táctil mínima de `44px` (`h-11` / `min-h-[44px]`) y aire lateral real (`px-4` / `mx-3`).

### 5.3 Safe Area Obligatoria & Alturas Dinámicas (`dvh` / `svh`)
- El viewport global **DEBE** incluir `viewport-fit=cover` (`viewportFit: "cover"` en `src/app/layout.tsx`).
- `<header>`, barra de navegación, drawer móvil, `<main>` y modales deben respetar `env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`, `env(safe-area-inset-left)` y `env(safe-area-inset-right)` con fallback seguro (`max(12px, env(safe-area-inset-top))`).
- Prohibido depender de `100vh` / `h-screen` / `min-h-screen` en contenedores raíz o modales; usar `min-h-dvh`, `h-dvh` o `max-h-[calc(100dvh-...)]` (o `svh` cuando corresponda) para evitar saltos o franjas planas en Safari iOS.
- En móvil, evitar `background-attachment: fixed` (usar `scroll` en `< md` y `fixed` solo `>= md`).

### 5.4 Regla Anti-Desborde (Cero Scroll Horizontal en 390px)
- Aplicar `overflow-x-clip` en `html`, `body` y wrappers de página con elementos `sticky`; aplicar `overflow-x-hidden` en modales, formularios y scroll containers internos.
- Todo hijo de `flex` o `grid` con texto dinámico o inputs debe incluir `min-w-0` y `max-w-full` (`box-border`), garantizando `scrollWidth <= clientWidth` en viewports de `390px`.
- En modales móviles, usar márgenes exteriores reales (`mx-3 sm:mx-auto`, `max-w-[calc(100vw-1.5rem)]`) y `-webkit-overflow-scrolling: touch` (`.touch-scroll`) con `touch-action: manipulation` en controles interactivos.
