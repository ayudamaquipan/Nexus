/**
 * NEXUS ERP - Núcleo Compartido Pro v5 (Seguridad, Firebase Auth + 7 Roles)
 * Roles soportados:
 *  - admin         : Acceso total (todos los módulos, usuarios y aprobaciones)
 *  - comercial     : SD (Clientes + Cotizaciones) y FI. Ve todas las cotizaciones;
 *                    solo edita las propias o las aprobadas por Admin.
 *  - planificacion : PM, PL y CS (ver y editar).
 *  - tecnico       : Solo Consulta de Servicios Cerrados (consulta_tecnico.html)
 *                    y Portal del Técnico (tecnico.html).
 *  - bodega        : MM (Inventario, stock, traspasos, lotes, recepciones). NO crea/elimina OC.
 *  - compras       : MM (Stock solo lectura). SÍ crea y gestiona Órdenes de Compra (OC).
 *  - supervisor    : Ver informes (CS/PL/PM), planificar repuestos (MM/PM/PL) y cotizar (SD).
 */
const ERP_CONFIG = {
  appName: "NEXUS ERP",
  appSubtitle: "Gestión Operacional Integrada",
  firebase: {
    apiKey: "AIzaSyCn6JLiifo22EnDtGNUIQraopHLL9IruzQ",
    authDomain: "sappime.firebaseapp.com",
    projectId: "sappime",
    storageBucket: "sappime.firebasestorage.app",
    messagingSenderId: "795983607465",
    appId: "1:795983607465:web:230ef1e30521d278ec9bb8"
  }
};

const ERP = (() => {
  let db = null;
  let auth = null;
  let mode = "LOCAL";
  let modalGuardInstalled = false;
  let securityUIInstalled = false;
  let clockTimer = null;
  let activeModuleGlobal = "HOME";

  // Estado de autenticación y permisos
  let currentUser = null; // { uid, email, nombre, rol, activo, tecnicoNombre }
  let authResolved = false;
  let authReadyResolvers = [];
  const authReadyCallbacks = [];
  const pendingSubscriptions = []; // { col, callback, unsubRef }
  let adminReqBadgeUnsub = null;
  let pendingEditRequestsCount = 0;

  const PREFIX = "nexus_erp_v1_";
  const THEME_KEY = "nexus_erp_theme";
  const LOCAL_SESSION_KEY = "nexus_erp_local_user_v4";

  // Aplicar tema guardado apenas se carga el script
  try {
    const savedTheme = localStorage.getItem(THEME_KEY) || "dark";
    document.documentElement.setAttribute("data-theme", savedTheme);
  } catch {}

  // --- Definición de los 6 Roles ---
  const ROLES = {
    admin: {
      label: "Administrador",
      color: "#38bdf8",
      home: "index.html",
      modules: ["HOME", "MM", "PM", "PL", "CS", "CLI", "SD", "FI", "APP", "TECH_LOOKUP"],
      desc: "Acceso total al sistema, gestión de usuarios y aprobación de permisos."
    },
    comercial: {
      label: "Comercial",
      color: "#a78bfa",
      home: "sd.html",
      modules: ["CLI", "SD", "FI"],
      desc: "Ve Comercial y Finanzas. Edita solo sus cotizaciones (las ajenas requieren permiso Admin)."
    },
    planificacion: {
      label: "Planificación",
      color: "#34d399",
      home: "planificacion.html",
      modules: ["PM", "PL", "CS", "APP", "TECH_LOOKUP"],
      desc: "Ver y editar Mantenimiento (PM), Planificación (PL) y Servicio Técnico (CS)."
    },
    tecnico: {
      label: "Técnico",
      color: "#fbbf24",
      home: "tecnico.html",
      modules: ["APP", "TECH_LOOKUP"],
      desc: "Solo consulta de servicios cerrados por número de servicio y Portal del Técnico."
    },
    bodega: {
      label: "Bodega",
      color: "#fb923c",
      home: "mm.html",
      modules: ["MM"],
      desc: "Gestiona stock, materiales, traspasos, lotes y recepciones. No puede generar OC."
    },
    compras: {
      label: "Compras",
      color: "#22d3ee",
      home: "mm.html?tab=compras",
      modules: ["MM"],
      desc: "Consulta stock en modo solo lectura y genera Órdenes de Compra (OC)."
    },
    supervisor: {
      label: "Supervisor",
      color: "#f472b6",
      home: "cs.html?tab=informes",
      modules: ["MM", "PM", "PL", "CS", "CLI", "SD", "APP", "TECH_LOOKUP"],
      desc: "Ve informes técnicos (CS/PL), planifica repuestos (MM/PM/PL) y puede cotizar (SD)."
    }
  };

  // Mapa de códigos de transacción
  const TRANSACTIONS = {
    "HOME":   "index.html",
    "/N":     "index.html",
    "MM":     "mm.html",
    "MM01":   "mm.html?action=new",
    "MM02":   "mm.html?tab=compras",
    "MM03":   "mm.html?tab=traspasos",
    "MM04":   "mm.html?tab=lotes",
    "PM":     "pm.html",
    "PM01":   "pm.html?action=new",
    "PM02":   "pm.html?tab=checklists",
    "PM03":   "pm.html?tab=planes",
    "PL":     "planificacion.html",
    "PL01":   "planificacion.html?action=new",
    "PL02":   "planificacion.html?tab=dia",
    "PL03":   "planificacion.html?tab=semana",
    "PL04":   "planificacion.html?tab=disponibilidad",
    "PL05":   "planificacion.html?tab=cotizaciones",
    "CS":     "cs.html",
    "CS01":   "cs.html?action=new-report",
    "CS02":   "cs.html?tab=despacho",
    "CS03":   "cs.html?tab=herramientas",
    "SD":     "sd.html",
    "SD01":   "sd.html?action=new",
    "SD02":   "sd.html?tab=facturacion",
    "SD03":   "sd.html?tab=clientes",
    "FI":     "fi.html",
    "FI01":   "fi.html?action=new",
    "FI02":   "fi.html?tab=analisis",
    "FI03":   "fi.html?tab=tributario",
    "FI04":   "fi.html?tab=presupuestos",
    "FI05":   "fi.html?tab=tesoreria",
    "APP":    "tecnico.html",
    "TEC01":  "consulta_tecnico.html"
  };

  const CMD_ITEMS = [
    { code: "HOME",  mod: "HOME", label: "Panel Ejecutivo Integrado", href: "index.html", keys: "inicio panel resumen dashboard home" },
    { code: "MM",    mod: "MM",   label: "Materiales, Bodega y Stock", href: "mm.html", keys: "bodega inventario repuestos stock mm" },
    { code: "MM01",  mod: "MM",   label: "Nuevo Repuesto / Material", href: "mm.html?action=new", keys: "nuevo material repuesto crear mm01" },
    { code: "MM02",  mod: "MM",   label: "Órdenes de Compra (OC)", href: "mm.html?tab=compras", keys: "compra oc proveedor recibir mm02" },
    { code: "MM03",  mod: "MM",   label: "Traspasos entre Bodegas", href: "mm.html?tab=traspasos", keys: "traspaso transferencia bodega mm03" },
    { code: "MM04",  mod: "MM",   label: "Lotes y Garantías", href: "mm.html?tab=lotes", keys: "lote serie garantia rma mm04" },
    { code: "PM",    mod: "PM",   label: "Mantenimiento y Equipos", href: "pm.html", keys: "mantenimiento ot orden trabajo equipo pm" },
    { code: "PM01",  mod: "PM",   label: "Nueva Orden de Trabajo", href: "pm.html?action=new", keys: "nueva ot orden trabajo pm01" },
    { code: "PM02",  mod: "PM",   label: "Tipos y Plantillas Checklist", href: "pm.html?tab=checklists", keys: "checklist plantilla horno amasadora pm02" },
    { code: "PM03",  mod: "PM",   label: "Planes Preventivos (MP)", href: "pm.html?tab=planes", keys: "plan preventivo calendario mp pm03" },
    { code: "PL",    mod: "PL",   label: "Planificación y Bandeja de Servicios", href: "planificacion.html", keys: "planificacion planificador servicios asignar req nv fixeat cotizaciones montaje pl" },
    { code: "PL01",  mod: "PL",   label: "Nuevo Servicio Planificado", href: "planificacion.html?action=new", keys: "nuevo servicio requerimiento asignar pl01" },
    { code: "PL02",  mod: "PL",   label: "Calendario Maestro (Día)", href: "planificacion.html?tab=dia", keys: "calendario diario tecnicos agenda disponibilidad pl02" },
    { code: "PL03",  mod: "PL",   label: "Calendario Semanal (Disponibilidad)", href: "planificacion.html?tab=semana", keys: "calendario semanal disponibilidad carga horas pl03" },
    { code: "PL04",  mod: "PL",   label: "Sin Asignar y Disponibilidad", href: "planificacion.html?tab=disponibilidad", keys: "disponibilidad sin asignar cola tecnicos pl04" },
    { code: "PL05",  mod: "PL",   label: "Cotizaciones SD por Planificar", href: "planificacion.html?tab=cotizaciones", keys: "cotizaciones servicio montaje pendientes planificar sd pl05" },
    { code: "CS",    mod: "CS",   label: "Servicio Técnico en Terreno", href: "cs.html", keys: "servicio tecnico terreno despacho cs" },
    { code: "CS01",  mod: "CS",   label: "Nuevo Informe Técnico", href: "cs.html?action=new-report", keys: "informe reporte tecnico firma cs01" },
    { code: "CS02",  mod: "CS",   label: "Tablero de Despacho y Rutas", href: "cs.html?tab=despacho", keys: "despacho ruta asignacion cs02" },
    { code: "CS03",  mod: "CS",   label: "Cargo de Herramientas", href: "cs.html?tab=herramientas", keys: "herramienta cargo acta cs03" },
    { code: "APP",   mod: "APP",  label: "Portal del Técnico (Informes)", href: "tecnico.html", keys: "portal tecnico movil app informes terreno" },
    { code: "TEC01", mod: "TECH_LOOKUP", label: "Consulta Servicios Cerrados", href: "consulta_tecnico.html", keys: "consulta cerrados buscar servicio numero ot tecnico" },
    { code: "SD",    mod: "SD",   label: "Ventas y Cotizaciones", href: "sd.html", keys: "ventas cotizaciones comercial sd" },
    { code: "SD01",  mod: "SD",   label: "Nueva Cotización Comercial", href: "sd.html?action=new", keys: "nueva cotizacion presupuesto sd01" },
    { code: "SD02",  mod: "SD",   label: "Facturación y Cobranza", href: "sd.html?tab=facturacion", keys: "factura cobranza abono dte sd02" },
    { code: "SD03",  mod: "CLI",  label: "Clientes y Sucursales", href: "sd.html?tab=clientes", keys: "clientes sucursales locales tiendas rut cartera matriz carga masiva sd03" },
    { code: "FI",    mod: "FI",   label: "Finanzas y Libro Diario", href: "fi.html", keys: "finanzas caja banco movimientos fi" },
    { code: "FI01",  mod: "FI",   label: "Nuevo Asiento Financiero", href: "fi.html?action=new", keys: "nuevo ingreso egreso gasto asiento fi01" },
    { code: "FI02",  mod: "FI",   label: "Estado de Resultados (P&L)", href: "fi.html?tab=analisis", keys: "pnl estado resultados grafico margen fi02" },
    { code: "FI03",  mod: "FI",   label: "Resumen IVA / F29", href: "fi.html?tab=tributario", keys: "iva f29 impuesto tributario rcv fi03" },
    { code: "FI04",  mod: "FI",   label: "Presupuestos y Gastos Fijos", href: "fi.html?tab=presupuestos", keys: "presupuesto fijo recurrente arriendo fi04" },
    { code: "FI05",  mod: "FI",   label: "Tesorería y Cuentas", href: "fi.html?tab=tesoreria", keys: "tesoreria cuentas bancos patrimonio fi05" }
  ];

  // Iconos vectoriales
  const ICONS = {
    HOME: `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>`,
    MM:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`,
    PM:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
    PL:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></svg>`,
    CS:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    CLI:  `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4M10 10h4M10 14h4M10 18h4"/></svg>`,
    SD:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>`,
    FI:   `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`,
    APP:  `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    TECH_LOOKUP: `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="m8 11 2 2 4-4"/></svg>`,
    SHIELD: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
    LOGOUT: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`,
    MENU: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>`,
    SUN:  `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
    MOON: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
    SEARCH: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent);flex-shrink:0;"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`
  };

  const MODULE_LABELS = {
    "HOME": "Inicio · Panel Ejecutivo",
    "MM":   "MM · Bodega y Compras",
    "PM":   "PM · Mantenimiento",
    "PL":   "PL · Planificación y Calendario",
    "CS":   "CS · Servicio Técnico",
    "SD":   "SD · Ventas y Facturación",
    "FI":   "FI · Finanzas y Caja",
    "APP":  "Portal del Técnico",
    "TECH_LOOKUP": "Consulta Servicios Cerrados"
  };

  // --- Conexión DB + Auto-carga de Firebase Auth SDK ---
  function connectDB() {
    const cfg = ERP_CONFIG.firebase;
    if (cfg && cfg.apiKey && typeof firebase !== "undefined") {
      try {
        if (!firebase.apps.length) firebase.initializeApp(cfg);
        db = firebase.firestore();
        if (typeof firebase.auth === "function") auth = firebase.auth();
        mode = "CLOUD";
      } catch (err) {
        console.error("Error conectando Firebase, usando Modo Local:", err);
        mode = "LOCAL";
      }
    } else {
      mode = "LOCAL";
    }
  }

  function ensureFirebaseAuthSDK() {
    return new Promise((resolve) => {
      if (mode !== "CLOUD") return resolve(false);
      if (typeof firebase !== "undefined" && typeof firebase.auth === "function") {
        auth = firebase.auth();
        return resolve(true);
      }
      const existing = document.querySelector('script[src*="firebase-auth-compat"]');
      if (existing) {
        existing.addEventListener("load", () => { auth = firebase.auth(); resolve(true); });
        existing.addEventListener("error", () => resolve(false));
        return;
      }
      const s = document.createElement("script");
      s.src = "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js";
      s.onload = () => {
        try { auth = firebase.auth(); resolve(true); }
        catch { resolve(false); }
      };
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  // --- Utilidades de Roles y Permisos ---
  function getRole() {
    return currentUser?.rol || "";
  }

  function getCurrentUser() {
    return currentUser ? { ...currentUser } : null;
  }

  function hasRole(...roles) {
    return Boolean(currentUser && roles.includes(currentUser.rol));
  }

  function canAccessModule(modId, user = currentUser) {
    if (!user || !user.rol) return false;
    const def = ROLES[user.rol];
    if (!def) return false;
    return def.modules.includes(modId);
  }

  function resolveEffectiveModule(declaredMod) {
    const path = (window.location.pathname || "").toLowerCase();
    if (path.includes("consulta_tecnico")) return "TECH_LOOKUP";
    if (path.includes("tecnico")) return "APP";
    return declaredMod || "HOME";
  }

  function canEditCotizacion(doc, user = currentUser) {
    if (!user || !doc) return false;
    if (user.rol === "admin") return true;
    if (user.rol !== "comercial" && user.rol !== "supervisor") return false;
    const uMail = String(user.email || "").trim().toLowerCase();
    const uUid = String(user.uid || "").trim();
    const ownerMail = String(doc.creadoPorEmail || "").trim().toLowerCase();
    const ownerUid = String(doc.creadoPorUid || "").trim();
    // Propia: coincide UID o email
    if ((ownerUid && uUid && ownerUid === uUid) || (ownerMail && uMail && ownerMail === uMail)) return true;
    // Permiso aprobado por Administrador
    const granted = Array.isArray(doc.permisoEdicionPara) ? doc.permisoEdicionPara : [];
    if (granted.some(x => {
      const s = String(x || "").trim().toLowerCase();
      return s && (s === uMail || s === uUid.toLowerCase());
    })) return true;
    return false;
  }

  function can(action, ctx = null) {
    const r = getRole();
    if (!r) return false;
    if (r === "admin") return true;

    switch (action) {
      case "mm.manageStock":     return r === "bodega" || r === "supervisor";
      case "mm.manageTransfers": return r === "bodega" || r === "supervisor";
      case "mm.manageLots":      return r === "bodega" || r === "supervisor";
      case "mm.receiveOC":       return r === "bodega" || r === "supervisor";
      case "mm.createOC":        return r === "compras" || r === "supervisor";
      case "mm.deleteOC":        return r === "compras";
      case "mm.readStock":       return r === "bodega" || r === "compras" || r === "planificacion" || r === "supervisor";
      case "sd.view":            return r === "comercial" || r === "supervisor";
      case "sd.createCot":       return r === "comercial" || r === "supervisor";
      case "sd.editCot":         return ctx ? canEditCotizacion(ctx) : (r === "comercial" || r === "supervisor");
      case "sd.deleteCot":       return ctx ? canEditCotizacion(ctx) : false;
      case "sd.manageClients":   return r === "comercial" || r === "supervisor";
      case "fi.view":            return r === "comercial";
      case "fi.write":           return r === "comercial";
      case "pl.manage":          return r === "planificacion" || r === "supervisor";
      case "pm.manage":          return r === "planificacion" || r === "supervisor";
      case "cs.manage":          return r === "planificacion" || r === "supervisor";
      case "tech.report":        return r === "tecnico" || r === "planificacion" || r === "supervisor";
      case "tech.lookupClosed":  return r === "tecnico" || r === "planificacion" || r === "supervisor";
      case "users.manage":       return false;
      default:                   return false;
    }
  }

  // Validación centralizada antes de escribir en Firestore / LocalStorage
  function assertWriteAllowed(col, op, payloadOrPatch = {}) {
    if (!currentUser) {
      throw new Error("Debes iniciar sesión para realizar esta acción.");
    }
    const r = currentUser.rol;
    if (r === "admin") return true;
    if (col === "erp_audit") return true;
    if (col === "erp_solicitudes_edicion" && op === "add" && (r === "comercial" || r === "supervisor")) return true;
    if (col === "erp_usuarios") {
      throw new Error("Solo el Administrador puede gestionar usuarios y roles.");
    }

    if (r === "bodega") {
      if (["mm_materiales", "mm_kardex", "mm_traspasos", "mm_lotes"].includes(col)) return true;
      if (col === "mm_compras" && op === "update") return true; // Recepción de OC en bodega
      if (col === "mm_compras" && (op === "add" || op === "remove")) {
        throw new Error("El rol Bodega no tiene permiso para generar ni anular Órdenes de Compra (OC).");
      }
      if (col === "fi_movimientos" && op === "add") return true; // Contabilización automática de recepción OC
      throw new Error("El rol Bodega solo puede operar inventario, traspasos, lotes y recepciones.");
    }

    if (r === "compras") {
      if (col === "mm_compras") return true;
      throw new Error("El rol Compras tiene acceso solo lectura al stock. Solo puede gestionar Órdenes de Compra (OC).");
    }

    if (r === "comercial") {
      if (["sd_cotizaciones", "sd_clientes", "fi_movimientos", "fi_cuentas", "fi_presupuestos", "fi_recurrentes"].includes(col)) return true;
      if (col === "pm_ordenes" && op === "update") {
        const keys = Object.keys(payloadOrPatch || {});
        if (keys.every(k => ["numNV", "ocCliente", "updatedAt"].includes(k))) return true;
      }
      throw new Error("El rol Comercial solo puede operar módulos de Comercial (SD) y Finanzas (FI).");
    }

    if (r === "planificacion") {
      if (["pm_ordenes", "pm_equipos", "pm_planes", "pm_checklists", "pl_notificaciones", "cs_tecnicos", "cs_informes", "cs_herramientas"].includes(col)) return true;
      if (["mm_materiales", "mm_kardex"].includes(col) && (op === "update" || op === "add")) return true; // Consumo repuestos en OT
      if (col === "sd_cotizaciones" && op === "update") {
        const keys = Object.keys(payloadOrPatch || {});
        if (keys.every(k => ["otId", "planificacionOT", "refOT", "planificacionEstado", "updatedAt"].includes(k))) return true;
      }
      throw new Error("El rol Planificación solo puede editar PM, PL y CS.");
    }

    if (r === "supervisor") {
      if ([
        "mm_materiales", "mm_kardex", "mm_traspasos", "mm_lotes", "mm_compras",
        "pm_ordenes", "pm_equipos", "pm_planes", "pm_checklists", "pl_notificaciones",
        "cs_tecnicos", "cs_informes", "cs_herramientas",
        "sd_cotizaciones", "sd_clientes"
      ].includes(col)) return true;
      if (col === "fi_movimientos" && op === "add") return true;
      throw new Error("El rol Supervisor no tiene acceso al módulo de Finanzas ni administración de usuarios.");
    }

    if (r === "tecnico") {
      if (col === "cs_informes" && (op === "add" || op === "update")) return true;
      if (col === "pm_ordenes" && op === "update") return true;
      if (col === "cs_tecnicos" && op === "update") return true;
      if (col === "pm_equipos" && op === "update") return true;
      if (["mm_materiales", "mm_kardex"].includes(col) && (op === "update" || op === "add")) return true;
      throw new Error("El rol Técnico solo puede registrar informes y avances de sus servicios.");
    }

    throw new Error("Tu rol no tiene permisos para realizar esta operación.");
  }

  // --- Protección global de modales ---
  function installModalGuard() {
    if (modalGuardInstalled) return;
    modalGuardInstalled = true;

    if (!document.getElementById("nexusModalGuardStyle")) {
      const style = document.createElement("style");
      style.id = "nexusModalGuardStyle";
      style.textContent = `
        @keyframes nexusModalPulse {
          0%   { transform: scale(1); }
          30%  { transform: scale(1.012); box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.45), 0 24px 60px rgba(0, 0, 0, 0.65); }
          65%  { transform: scale(0.996); }
          100% { transform: scale(1); }
        }
        .modal-box.nexus-modal-pulse { animation: nexusModalPulse 0.26s ease; }

        /* --- Auth Overlay & Admin Panel --- */
        .nx-auth-overlay {
          position: fixed; inset: 0; z-index: 9999;
          background: radial-gradient(circle at 20% 20%, rgba(14,165,233,0.18), transparent 45%), #020617;
          display: flex; align-items: center; justify-content: center; padding: 18px;
          font-family: var(--font-sans, 'Segoe UI', system-ui, sans-serif);
          color: #f8fafc;
        }
        .nx-auth-overlay.hidden { display: none !important; }
        .nx-auth-card {
          width: 100%; max-width: 440px;
          background: rgba(15, 23, 42, 0.96);
          border: 1px solid rgba(56, 189, 248, 0.35);
          border-radius: 18px; padding: 28px 26px;
          box-shadow: 0 28px 70px rgba(0, 0, 0, 0.72);
          display: flex; flex-direction: column; gap: 16px;
        }
        .nx-auth-brand { display: flex; align-items: center; gap: 12px; }
        .nx-auth-logo {
          width: 44px; height: 44px; border-radius: 12px;
          background: linear-gradient(135deg, #38bdf8, #0284c7);
          color: #06101f; font-weight: 900; font-size: 18px;
          display: grid; place-items: center; flex-shrink: 0;
        }
        .nx-auth-brand h2 { margin: 0; font-size: 19px; color: #f8fafc; }
        .nx-auth-brand p { margin: 2px 0 0; font-size: 12px; color: #94a3b8; }
        .nx-auth-field { display: flex; flex-direction: column; gap: 5px; }
        .nx-auth-field label { font-size: 12px; color: #cbd5e1; font-weight: 600; }
        .nx-auth-inp {
          width: 100%; padding: 10px 12px; border-radius: 10px;
          border: 1px solid rgba(148,163,184,0.28); background: rgba(2,6,23,0.75);
          color: #f8fafc; font-size: 13.5px; outline: none; box-sizing: border-box;
        }
        .nx-auth-inp:focus { border-color: #38bdf8; box-shadow: 0 0 0 3px rgba(56,189,248,0.18); }
        .nx-auth-btn {
          width: 100%; padding: 11px 14px; border-radius: 10px; border: none;
          background: linear-gradient(135deg, #38bdf8, #0284c7); color: #06101f;
          font-size: 14px; font-weight: 800; cursor: pointer; transition: filter 0.15s;
        }
        .nx-auth-btn:hover { filter: brightness(1.08); }
        .nx-auth-btn:disabled { opacity: 0.55; cursor: not-allowed; }
        .nx-auth-btn-sec {
          width: 100%; padding: 9px 12px; border-radius: 10px;
          border: 1px solid rgba(148,163,184,0.3); background: transparent;
          color: #cbd5e1; font-size: 12.5px; font-weight: 600; cursor: pointer;
        }
        .nx-auth-btn-sec:hover { border-color: #38bdf8; color: #38bdf8; }
        .nx-auth-err {
          display: none; padding: 9px 11px; border-radius: 9px;
          background: rgba(244,63,94,0.14); border: 1px solid rgba(244,63,94,0.38);
          color: #fda4af; font-size: 12px; line-height: 1.4;
        }
        .nx-auth-err.show { display: block; }
        .nx-auth-ok {
          display: none; padding: 9px 11px; border-radius: 9px;
          background: rgba(16,185,129,0.14); border: 1px solid rgba(16,185,129,0.38);
          color: #6ee7b7; font-size: 12px; line-height: 1.4;
        }
        .nx-auth-ok.show { display: block; }
        .nx-user-pill {
          display: inline-flex; align-items: center; gap: 7px;
          padding: 4px 10px; border-radius: 999px;
          background: rgba(56,189,248,0.1); border: 1px solid var(--border-bright, rgba(56,189,248,0.3));
          font-size: 12px; font-weight: 600; color: var(--text-main, #f8fafc);
          max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .nx-role-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
        .nx-admin-btn {
          position: relative; display: inline-flex; align-items: center; gap: 5px;
          padding: 6px 10px; border-radius: 9px; cursor: pointer;
          background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.38);
          color: var(--accent, #38bdf8); font-size: 12px; font-weight: 700;
        }
        .nx-admin-btn:hover { background: rgba(56,189,248,0.22); }
        .nx-req-dot {
          display: none; min-width: 17px; height: 17px; padding: 0 4px;
          border-radius: 999px; background: #f43f5e; color: #fff;
          font-size: 10px; font-weight: 800; align-items: center; justify-content: center;
        }
        .nx-req-dot.show { display: inline-flex; }
        .nx-modal-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border, #1e293b); padding-bottom: 10px; flex-wrap: wrap; }
        .nx-mtab {
          padding: 6px 12px; border-radius: 8px; border: 1px solid transparent;
          background: transparent; color: var(--text-muted, #94a3b8); font-size: 12.5px; font-weight: 700; cursor: pointer;
        }
        .nx-mtab.active { background: rgba(56,189,248,0.15); border-color: rgba(56,189,248,0.4); color: var(--accent, #38bdf8); }
        .nx-admin-panel { display: none; flex-direction: column; gap: 12px; }
        .nx-admin-panel.active { display: flex; }
        .nx-tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
        .nx-tbl th, .nx-tbl td { border-bottom: 1px solid var(--border, #1e293b); padding: 8px 7px; text-align: left; }
        .nx-tbl th { font-size: 10.5px; text-transform: uppercase; color: var(--text-muted, #94a3b8); }
        .nx-denied-box {
          max-width: 480px; text-align: center;
          background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(244,63,94,0.4);
          border-radius: 18px; padding: 28px 24px; display: flex; flex-direction: column; gap: 14px;
        }
        .nx-denied-links { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 6px; }
        .nx-denied-links a, .nx-denied-links button {
          padding: 9px 15px; border-radius: 10px; font-size: 13px; font-weight: 700; text-decoration: none; cursor: pointer;
        }
        .nx-btn-primary-lk { background: #38bdf8; color: #06101f; border: none; }
        .nx-btn-sec-lk { background: transparent; color: #cbd5e1; border: 1px solid rgba(148,163,184,0.35); }
      `;
      document.head.appendChild(style);
    }

    let lastTipAt = 0;
    function pulseModal(backdrop) {
      const box = backdrop?.querySelector(".modal-box");
      if (box) {
        box.classList.remove("nexus-modal-pulse");
        void box.offsetWidth;
        box.classList.add("nexus-modal-pulse");
      }
      const now = Date.now();
      if (now - lastTipAt > 2600) {
        lastTipAt = now;
        toast("Usa 'Cancelar' o '×' para cerrar la ventana", "warn");
      }
    }

    document.addEventListener("click", (e) => {
      const el = e.target;
      if (el && el.classList && el.classList.contains("modal-backdrop") && el.classList.contains("open")) {
        e.stopPropagation();
        e.stopImmediatePropagation();
        e.preventDefault();
        pulseModal(el);
      }
    }, true);

    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const openModals = Array.from(document.querySelectorAll(".modal-backdrop.open"));
      if (!openModals.length) return;
      const hasFormModal = openModals.some(m => Boolean(m.querySelector("form, input, textarea, select")));
      if (hasFormModal) {
        e.stopPropagation();
        e.stopImmediatePropagation();
        e.preventDefault();
        pulseModal(openModals[openModals.length - 1]);
      }
    }, true);
  }

  // --- LocalStorage Fallback ---
  function readLocal(col) {
    try { return JSON.parse(localStorage.getItem(PREFIX + col) || "[]"); }
    catch { return []; }
  }
  function writeLocal(col, items) {
    localStorage.setItem(PREFIX + col, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent("nexus-db-change", { detail: { col } }));
  }

  // --- API Unificada de Base de Datos (con Auth Guard y Subscripción Diferida) ---
  function attachCloudSubscription(entry) {
    if (entry.activeUnsub || !db || !currentUser) return;
    entry.activeUnsub = db.collection(entry.col).orderBy("createdAt", "desc").onSnapshot(
      (snap) => {
        const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        entry.callback(rows);
      },
      (err) => {
        console.error("Error Firestore en " + entry.col + ":", err);
        if (err && err.code === "permission-denied") {
          toast("Sin permiso de lectura para " + entry.col, "warn");
        } else {
          toast("Error de lectura en Firebase", "danger");
        }
      }
    );
  }

  function flushPendingSubscriptions() {
    if (mode !== "CLOUD" || !currentUser) return;
    pendingSubscriptions.forEach(entry => {
      if (!entry.cancelled) attachCloudSubscription(entry);
    });
  }

  function detachAllCloudSubscriptions() {
    pendingSubscriptions.forEach(entry => {
      if (entry.activeUnsub) {
        try { entry.activeUnsub(); } catch {}
        entry.activeUnsub = null;
      }
    });
    if (adminReqBadgeUnsub) {
      try { adminReqBadgeUnsub(); } catch {}
      adminReqBadgeUnsub = null;
    }
  }

  function subscribe(col, callback) {
    if (mode === "CLOUD") {
      const entry = { col, callback, activeUnsub: null, cancelled: false };
      pendingSubscriptions.push(entry);
      if (currentUser && canAccessModule(activeModuleGlobal)) {
        attachCloudSubscription(entry);
      }
      return () => {
        entry.cancelled = true;
        if (entry.activeUnsub) {
          try { entry.activeUnsub(); } catch {}
          entry.activeUnsub = null;
        }
      };
    } else {
      const emit = () => callback(readLocal(col));
      emit();
      const onCustom = (e) => { if (!e.detail || e.detail.col === col) emit(); };
      const onStorage = (e) => { if (e.key === PREFIX + col) emit(); };
      window.addEventListener("nexus-db-change", onCustom);
      window.addEventListener("storage", onStorage);
      return () => {
        window.removeEventListener("nexus-db-change", onCustom);
        window.removeEventListener("storage", onStorage);
      };
    }
  }

  async function getAll(col) {
    if (mode === "CLOUD") {
      if (!currentUser) await waitForAuth();
      const snap = await db.collection(col).orderBy("createdAt", "desc").get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    return readLocal(col);
  }

  async function add(col, data, logMessage = null) {
    assertWriteAllowed(col, "add", data);
    const authorFields = currentUser ? {
      creadoPorUid: data.creadoPorUid || currentUser.uid || "",
      creadoPorEmail: data.creadoPorEmail || currentUser.email || "",
      creadoPorNombre: data.creadoPorNombre || currentUser.nombre || currentUser.email || ""
    } : {};
    const record = {
      ...data,
      ...authorFields,
      createdAt: new Date().toISOString()
    };
    let createdId = "";

    if (mode === "CLOUD") {
      const ref = await db.collection(col).add(record);
      createdId = ref.id;
    } else {
      const items = readLocal(col);
      createdId = "id_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
      items.unshift({ id: createdId, ...record });
      writeLocal(col, items);
    }

    if (logMessage && col !== "erp_audit") {
      await add("erp_audit", {
        modulo: col.split("_")[0].toUpperCase(),
        mensaje: logMessage,
        refId: data.codigo || createdId,
        usuario: currentUser?.email || ""
      }).catch(() => {});
    }
    return createdId;
  }

  async function update(col, id, patch) {
    assertWriteAllowed(col, "update", patch);
    const cleanPatch = {
      ...patch,
      ...(currentUser ? { editadoPorEmail: currentUser.email || "" } : {}),
      updatedAt: new Date().toISOString()
    };
    if (mode === "CLOUD") {
      await db.collection(col).doc(id).update(cleanPatch);
    } else {
      const items = readLocal(col).map(i => i.id === id ? { ...i, ...cleanPatch } : i);
      writeLocal(col, items);
    }
  }

  async function remove(col, id) {
    assertWriteAllowed(col, "remove", {});
    if (mode === "CLOUD") {
      await db.collection(col).doc(id).delete();
    } else {
      const items = readLocal(col).filter(i => i.id !== id);
      writeLocal(col, items);
    }
  }

  // --- Solicitud de permiso de edición (Comercial -> Admin) ---
  async function requestCotizacionEdit(doc, motivo = "") {
    if (!currentUser) return toast("Debes iniciar sesión", "warn");
    const reqPayload = {
      cotizacionId: doc.id,
      cotizacionCodigo: doc.codigo || "",
      cliente: doc.cliente || "",
      duenoEmail: doc.creadoPorEmail || "Sin asignar",
      duenoNombre: doc.creadoPorNombre || doc.creadoPorEmail || "Otro usuario",
      solicitanteUid: currentUser.uid || "",
      solicitanteEmail: currentUser.email || "",
      solicitanteNombre: currentUser.nombre || currentUser.email || "",
      motivo: String(motivo || "Actualización comercial solicitada").trim(),
      estado: "Pendiente"
    };
    await add("erp_solicitudes_edicion", reqPayload, `Solicitud edición ${doc.codigo} por ${reqPayload.solicitanteEmail}`);
    toast(`Solicitud enviada al Administrador para editar ${doc.codigo}`, "ok");
    return true;
  }

  // --- Gestión de Autenticación, Pantalla de Login y Panel Admin ---
  function waitForAuth() {
    if (authResolved && currentUser) return Promise.resolve(currentUser);
    return new Promise((resolve) => authReadyResolvers.push(resolve));
  }

  function onAuthReady(cb) {
    if (typeof cb !== "function") return;
    authReadyCallbacks.push(cb);
    if (authResolved && currentUser) {
      try { cb(currentUser); } catch (e) { console.error(e); }
    }
  }

  function notifyAuthReady(user) {
    authResolved = true;
    while (authReadyResolvers.length) {
      const r = authReadyResolvers.shift();
      try { r(user); } catch {}
    }
    authReadyCallbacks.forEach(cb => {
      try { cb(user); } catch (e) { console.error(e); }
    });
    window.dispatchEvent(new CustomEvent("nexus-auth-ready", { detail: { user } }));
  }

  async function loadOrBootstrapUserProfile(fbUser) {
    const uid = fbUser.uid;
    const email = (fbUser.email || "").toLowerCase();
    const uRef = db.collection("erp_usuarios").doc(uid);
    const snap = await uRef.get();
    if (snap.exists) {
      return { uid, ...snap.data() };
    }
    // Si no existe perfil por UID, buscar si el Admin lo pre-registró en pre_{email}
    if (email) {
      const preRef = db.collection("erp_usuarios").doc("pre_" + email);
      const preSnap = await preRef.get().catch(() => null);
      if (preSnap && preSnap.exists) {
        const d = preSnap.data() || {};
        const profile = { ...d, uid, email, preReg: false, updatedAt: new Date().toISOString() };
        await uRef.set(profile, { merge: true });
        await preRef.delete().catch(() => {});
        return profile;
      }
    }
    // Bootstrap automático: si aún no hay NINGÚN usuario en erp_usuarios, el primero es Administrador
    const anySnap = await db.collection("erp_usuarios").limit(1).get().catch(() => null);
    if (anySnap && anySnap.empty) {
      const adminProfile = {
        uid,
        email,
        nombre: fbUser.displayName || email.split("@")[0] || "Administrador",
        rol: "admin",
        activo: true,
        createdAt: new Date().toISOString()
      };
      await uRef.set(adminProfile);
      return adminProfile;
    }
    return null;
  }

  function installSecurityOverlays() {
    if (securityUIInstalled) return;
    securityUIInstalled = true;

    const overlayHTML = `
      <!-- Pantalla de Login / Acceso Restringido -->
      <div id="nxAuthOverlay" class="nx-auth-overlay">
        <div class="nx-auth-card" id="nxLoginCard">
          <div class="nx-auth-brand">
            <div class="nx-auth-logo">NX</div>
            <div>
              <h2>${esc(ERP_CONFIG.appName)}</h2>
              <p>Acceso seguro con roles y permisos</p>
            </div>
          </div>

          <div id="nxAuthErr" class="nx-auth-err"></div>
          <div id="nxAuthOk" class="nx-auth-ok"></div>

          <form id="nxLoginForm" style="display:flex;flex-direction:column;gap:12px;">
            <div class="nx-auth-field">
              <label>Correo electrónico</label>
              <input type="email" id="nxLoginEmail" class="nx-auth-inp" placeholder="usuario@empresa.cl" autocomplete="username" required />
            </div>
            <div class="nx-auth-field">
              <label>Contraseña</label>
              <input type="password" id="nxLoginPass" class="nx-auth-inp" placeholder="••••••••" autocomplete="current-password" required />
            </div>
            <button type="submit" id="nxLoginBtn" class="nx-auth-btn">Iniciar Sesión</button>
          </form>

          <div id="nxBootstrapWrap" style="display:none;border-top:1px solid rgba(148,163,184,0.2);padding-top:12px;flex-direction:column;gap:8px;">
            <div style="font-size:11.5px;color:#94a3b8;text-align:center;">¿Primera vez configurando el sistema?</div>
            <button type="button" id="nxToggleBootstrapBtn" class="nx-auth-btn-sec">Crear cuenta de Administrador inicial</button>
          </div>

          <form id="nxBootstrapForm" style="display:none;flex-direction:column;gap:10px;border-top:1px solid rgba(148,163,184,0.2);padding-top:12px;">
            <strong style="font-size:13px;color:#38bdf8;">Registrar Primer Administrador</strong>
            <div class="nx-auth-field">
              <label>Nombre completo</label>
              <input type="text" id="nxBootName" class="nx-auth-inp" placeholder="Ej: Cristian Pimentel" required />
            </div>
            <div class="nx-auth-field">
              <label>Correo Administrador</label>
              <input type="email" id="nxBootEmail" class="nx-auth-inp" placeholder="admin@empresa.cl" required />
            </div>
            <div class="nx-auth-field">
              <label>Contraseña (mín. 6 caracteres)</label>
              <input type="password" id="nxBootPass" class="nx-auth-inp" minlength="6" placeholder="Mínimo 6 caracteres" required />
            </div>
            <button type="submit" id="nxBootSubmit" class="nx-auth-btn">Crear Administrador y Entrar</button>
          </form>

          <div id="nxLocalRolePicker" style="display:none;flex-direction:column;gap:8px;border-top:1px solid rgba(148,163,184,0.2);padding-top:12px;">
            <strong style="font-size:12px;color:#fbbf24;">Modo Local (sin Firebase): probar como rol</strong>
            <select id="nxLocalRoleSel" class="nx-auth-inp">
              ${Object.entries(ROLES).map(([k, v]) => `<option value="${k}">${esc(v.label)} — ${esc(v.desc.slice(0, 46))}</option>`).join("")}
            </select>
            <button type="button" id="nxLocalEnterBtn" class="nx-auth-btn">Entrar en Modo Local</button>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:#64748b;">
            <button type="button" id="nxResetPassBtn" style="background:none;border:none;color:#38bdf8;cursor:pointer;font-size:11.5px;padding:0;">¿Olvidaste tu contraseña?</button>
            <span id="nxAuthModeTag">Verificando sesión...</span>
          </div>
        </div>

        <div class="nx-denied-box" id="nxDeniedCard" style="display:none;">
          <div style="font-size:34px;line-height:1;">&#128274;</div>
          <h2 style="margin:0;font-size:19px;">Acceso restringido para tu perfil</h2>
          <p id="nxDeniedMsg" style="margin:0;font-size:13px;color:#94a3b8;line-height:1.5;"></p>
          <div class="nx-denied-links" id="nxDeniedLinks"></div>
        </div>
      </div>

      <!-- Modal Administrador: Usuarios, Roles y Solicitudes de Edición -->
      <div class="modal-backdrop" id="nxModalAdminUsers" style="z-index:160;">
        <div class="modal-box" style="max-width:860px;">
          <div class="modal-header">
            <h3>Administración de Usuarios, Roles y Permisos</h3>
            <button type="button" class="modal-close" id="nxCloseAdminModal">&times;</button>
          </div>

          <div class="nx-modal-tabs">
            <button type="button" class="nx-mtab active" data-nxtab="users">Usuarios y Roles</button>
            <button type="button" class="nx-mtab" data-nxtab="create">+ Crear Usuario</button>
            <button type="button" class="nx-mtab" data-nxtab="requests">
              Solicitudes de Edición <span id="nxTabReqBadge" class="nx-req-dot" style="margin-left:5px;">0</span>
            </button>
          </div>

          <div class="nx-admin-panel active" id="nxPanel-users">
            <p style="margin:0;font-size:12px;color:var(--text-muted);">
              Cambia roles o desactiva cuentas en vivo. Al desactivar una cuenta, se bloquea su acceso al sistema de inmediato.
            </p>
            <div style="overflow-x:auto;">
              <table class="nx-tbl">
                <thead>
                  <tr><th>Usuario / Correo</th><th>Rol</th><th>Estado</th><th>Acciones</th></tr>
                </thead>
                <tbody id="nxAdminUsersTbody">
                  <tr><td colspan="4" style="color:var(--text-muted);text-align:center;padding:18px;">Cargando usuarios...</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="nx-admin-panel" id="nxPanel-create">
            <p style="margin:0;font-size:12px;color:var(--text-muted);">
              Crea la cuenta directamente en <strong>Firebase Authentication</strong> y su perfil en <strong>Firestore</strong> sin cerrar tu sesión de Administrador.
            </p>
            <form id="nxCreateUserForm" style="display:grid;grid-template-columns:1fr 1fr;gap:11px;">
              <div class="nx-auth-field">
                <label>Nombre completo *</label>
                <input type="text" id="nxNewNombre" class="nx-auth-inp" placeholder="Ej: Carolina Muñoz" required />
              </div>
              <div class="nx-auth-field">
                <label>Rol en NEXUS ERP *</label>
                <select id="nxNewRol" class="nx-auth-inp" required>
                  ${Object.entries(ROLES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("")}
                </select>
              </div>
              <div class="nx-auth-field">
                <label>Correo electrónico *</label>
                <input type="email" id="nxNewEmail" class="nx-auth-inp" placeholder="usuario@empresa.cl" required />
              </div>
              <div class="nx-auth-field">
                <label>Contraseña inicial * (mín. 6)</label>
                <input type="password" id="nxNewPass" class="nx-auth-inp" minlength="6" placeholder="Clave inicial" required />
              </div>
              <div class="nx-auth-field" style="grid-column:1/-1;">
                <div id="nxNewRoleDesc" style="font-size:11.5px;padding:8px 10px;border-radius:8px;background:rgba(56,189,248,0.09);border:1px solid rgba(56,189,248,0.28);color:#7dd3fc;"></div>
              </div>
              <div style="grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">
                <button type="submit" id="nxBtnCreateUser" class="nx-auth-btn" style="width:auto;padding:9px 18px;">Crear Usuario</button>
              </div>
            </form>
          </div>

          <div class="nx-admin-panel" id="nxPanel-requests">
            <p style="margin:0;font-size:12px;color:var(--text-muted);">
              Cuando un usuario <strong>Comercial</strong> necesita editar una cotización creada por otro compañero, su solicitud aparece aquí. Al aprobar, queda habilitado para editar esa cotización.
            </p>
            <div style="overflow-x:auto;">
              <table class="nx-tbl">
                <thead>
                  <tr><th>Cotización / Cliente</th><th>Solicitante</th><th>Creador Original</th><th>Motivo</th><th>Estado / Acción</th></tr>
                </thead>
                <tbody id="nxAdminReqsTbody">
                  <tr><td colspan="5" style="color:var(--text-muted);text-align:center;padding:18px;">Sin solicitudes de edición.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML("beforeend", overlayHTML);

    const setAuthMsg = (err = "", ok = "") => {
      const eEl = document.getElementById("nxAuthErr");
      const oEl = document.getElementById("nxAuthOk");
      eEl.textContent = err; eEl.classList.toggle("show", Boolean(err));
      oEl.textContent = ok; oEl.classList.toggle("show", Boolean(ok));
    };

    document.getElementById("nxToggleBootstrapBtn").addEventListener("click", () => {
      const bf = document.getElementById("nxBootstrapForm");
      bf.style.display = bf.style.display === "none" ? "flex" : "none";
    });

    document.getElementById("nxLoginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAuthMsg();
      if (mode !== "CLOUD" || !auth) return setAuthMsg("Firebase Auth no está disponible. Revisa tu conexión.");
      const email = document.getElementById("nxLoginEmail").value.trim().toLowerCase();
      const pass = document.getElementById("nxLoginPass").value;
      const btn = document.getElementById("nxLoginBtn");
      try {
        btn.disabled = true; btn.textContent = "Ingresando...";
        await auth.signInWithEmailAndPassword(email, pass);
      } catch (err) {
        const msg = err.code === "auth/invalid-credential" || err.code === "auth/wrong-password" || err.code === "auth/user-not-found"
          ? "Correo o contraseña incorrectos."
          : err.code === "auth/operation-not-allowed"
            ? "Activa 'Correo electrónico / Contraseña' en Firebase Console → Authentication → Sign-in method."
            : (err.message || "Error al iniciar sesión.");
        setAuthMsg(msg);
      } finally {
        btn.disabled = false; btn.textContent = "Iniciar Sesión";
      }
    });

    document.getElementById("nxBootstrapForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAuthMsg();
      if (mode !== "CLOUD" || !auth) return setAuthMsg("Firebase Auth no disponible.");
      const nombre = document.getElementById("nxBootName").value.trim();
      const email = document.getElementById("nxBootEmail").value.trim().toLowerCase();
      const pass = document.getElementById("nxBootPass").value;
      const btn = document.getElementById("nxBootSubmit");
      try {
        btn.disabled = true; btn.textContent = "Creando Administrador...";
        const anySnap = await db.collection("erp_usuarios").limit(1).get().catch(() => null);
        if (anySnap && !anySnap.empty) {
          throw new Error("Ya existe un Administrador registrado. Inicia sesión con tu cuenta.");
        }
        const cred = await auth.createUserWithEmailAndPassword(email, pass);
        await db.collection("erp_usuarios").doc(cred.user.uid).set({
          uid: cred.user.uid,
          email,
          nombre,
          rol: "admin",
          activo: true,
          createdAt: new Date().toISOString()
        });
        setAuthMsg("", "Administrador creado. Ingresando...");
      } catch (err) {
        setAuthMsg(err.code === "auth/operation-not-allowed"
          ? "Debes habilitar 'Correo electrónico / Contraseña' en Firebase Console → Authentication → Sign-in method."
          : (err.message || "No se pudo crear el Administrador."));
      } finally {
        btn.disabled = false; btn.textContent = "Crear Administrador y Entrar";
      }
    });

    document.getElementById("nxResetPassBtn").addEventListener("click", async () => {
      setAuthMsg();
      if (mode !== "CLOUD" || !auth) return;
      const email = document.getElementById("nxLoginEmail").value.trim().toLowerCase();
      if (!email) return setAuthMsg("Escribe tu correo arriba y vuelve a presionar '¿Olvidaste tu contraseña?'.");
      try {
        await auth.sendPasswordResetEmail(email);
        setAuthMsg("", `Se envió un enlace de recuperación a ${email}.`);
      } catch (err) {
        setAuthMsg(err.message || "No se pudo enviar el correo de recuperación.");
      }
    });

    document.getElementById("nxLocalEnterBtn").addEventListener("click", () => {
      const rol = document.getElementById("nxLocalRoleSel").value;
      const localUser = {
        uid: "local_" + rol,
        email: `${rol}@local.nexus`,
        nombre: `Usuario ${ROLES[rol]?.label || rol}`,
        rol,
        activo: true
      };
      try { localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(localUser)); } catch {}
      applyAuthenticatedUser(localUser);
    });

    // Modal Admin listeners
    document.getElementById("nxCloseAdminModal").addEventListener("click", () => {
      document.getElementById("nxModalAdminUsers").classList.remove("open");
    });
    document.querySelectorAll("[data-nxtab]").forEach(btn => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.nxtab;
        document.querySelectorAll("[data-nxtab]").forEach(b => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".nx-admin-panel").forEach(p => p.classList.toggle("active", p.id === `nxPanel-${t}`));
        if (t === "users") loadAdminUsersTable();
        if (t === "requests") loadAdminRequestsTable();
      });
    });

    const updateRoleDesc = () => {
      const r = document.getElementById("nxNewRol").value;
      document.getElementById("nxNewRoleDesc").textContent = `${ROLES[r]?.label || r}: ${ROLES[r]?.desc || ""}`;
    };
    document.getElementById("nxNewRol").addEventListener("change", updateRoleDesc);
    updateRoleDesc();

    document.getElementById("nxCreateUserForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!hasRole("admin")) return toast("Solo el Administrador puede crear usuarios", "danger");
      const nombre = document.getElementById("nxNewNombre").value.trim();
      const email = document.getElementById("nxNewEmail").value.trim().toLowerCase();
      const pass = document.getElementById("nxNewPass").value;
      const rol = document.getElementById("nxNewRol").value;
      const btn = document.getElementById("nxBtnCreateUser");
      try {
        btn.disabled = true; btn.textContent = "Creando...";
        if (mode === "CLOUD") {
          // Instancia secundaria temporal para NO cerrar la sesión del Administrador actual
          const tempName = "AdminCreator_" + Date.now();
          const secApp = firebase.initializeApp(ERP_CONFIG.firebase, tempName);
          let linkedExisting = false;
          try {
            const secAuth = secApp.auth();
            try {
              const cred = await secAuth.createUserWithEmailAndPassword(email, pass);
              const newUid = cred.user.uid;
              await secAuth.signOut();
              await db.collection("erp_usuarios").doc(newUid).set({
                uid: newUid,
                email,
                nombre,
                rol,
                activo: true,
                creadoPorEmail: currentUser.email,
                createdAt: new Date().toISOString()
              });
            } catch (authErr) {
              if (authErr && authErr.code === "auth/email-already-in-use") {
                // La cuenta ya existe en Firebase Auth: pre-registrar su rol en Firestore para vincularla al iniciar sesión
                await db.collection("erp_usuarios").doc("pre_" + email).set({
                  uid: "pre_" + email,
                  email,
                  nombre,
                  rol,
                  activo: true,
                  preReg: true,
                  creadoPorEmail: currentUser.email,
                  createdAt: new Date().toISOString()
                }, { merge: true });
                linkedExisting = true;
              } else {
                throw authErr;
              }
            }
          } finally {
            await secApp.delete().catch(() => {});
          }
          if (linkedExisting) {
            document.getElementById("nxCreateUserForm").reset();
            updateRoleDesc();
            toast(`Correo ya existía en Firebase Auth: rol ${ROLES[rol].label} asignado (entra con su clave actual o usa 'Clave')`, "ok");
            document.querySelector('[data-nxtab="users"]').click();
            return;
          }
        } else {
          const list = readLocal("erp_usuarios");
          list.unshift({ id: "u_" + Date.now(), uid: "u_" + Date.now(), email, nombre, rol, activo: true, createdAt: new Date().toISOString() });
          writeLocal("erp_usuarios", list);
        }
        document.getElementById("nxCreateUserForm").reset();
        updateRoleDesc();
        toast(`Usuario ${nombre} (${ROLES[rol].label}) creado correctamente`, "ok");
        document.querySelector('[data-nxtab="users"]').click();
      } catch (err) {
        const code = err?.code || "";
        const friendly = code === "auth/weak-password"
          ? "La contraseña debe tener al menos 6 caracteres."
          : code === "auth/invalid-email"
            ? "El correo electrónico no tiene un formato válido."
            : code === "auth/operation-not-allowed"
              ? "Activa 'Correo electrónico / Contraseña' en Firebase Console → Authentication → Sign-in method."
              : code === "permission-denied"
                ? "Permisos insuficientes en Firestore. Asegúrate de haber publicado las nuevas Reglas de Firestore."
                : (err.message || err);
        alert("No se pudo crear el usuario:\n" + friendly);
      } finally {
        btn.disabled = false; btn.textContent = "Crear Usuario";
      }
    });

    document.getElementById("nxAdminUsersTbody").addEventListener("change", async (e) => {
      const sel = e.target.closest("[data-u-role]");
      if (!sel || !hasRole("admin")) return;
      const uid = sel.dataset.uRole;
      const newRol = sel.value;
      if (uid === currentUser.uid && newRol !== "admin") {
        sel.value = "admin";
        return toast("No puedes quitarte a ti mismo el rol de Administrador", "warn");
      }
      if (mode === "CLOUD") await db.collection("erp_usuarios").doc(uid).update({ rol: newRol, updatedAt: new Date().toISOString() });
      else writeLocal("erp_usuarios", readLocal("erp_usuarios").map(u => (u.uid === uid || u.id === uid) ? { ...u, rol: newRol } : u));
      toast(`Rol actualizado a ${ROLES[newRol]?.label || newRol}`, "ok");
    });

    document.getElementById("nxAdminUsersTbody").addEventListener("click", async (e) => {
      const tog = e.target.closest("[data-u-toggle]");
      if (tog && hasRole("admin")) {
        const uid = tog.dataset.uToggle;
        if (uid === currentUser.uid) return toast("No puedes desactivar tu propia cuenta", "warn");
        const nextAct = tog.dataset.next === "1";
        if (mode === "CLOUD") await db.collection("erp_usuarios").doc(uid).update({ activo: nextAct, updatedAt: new Date().toISOString() });
        else writeLocal("erp_usuarios", readLocal("erp_usuarios").map(u => (u.uid === uid || u.id === uid) ? { ...u, activo: nextAct } : u));
        toast(nextAct ? "Usuario activado" : "Usuario desactivado", "ok");
        loadAdminUsersTable();
        return;
      }
      const rst = e.target.closest("[data-u-reset]");
      if (rst && mode === "CLOUD" && auth) {
        const mail = rst.dataset.uReset;
        try {
          await auth.sendPasswordResetEmail(mail);
          toast(`Enlace de cambio de clave enviado a ${mail}`, "ok");
        } catch (err) {
          toast("Error enviando correo: " + (err.message || err), "danger");
        }
      }
    });

    document.getElementById("nxAdminReqsTbody").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-req-act]");
      if (!btn || !hasRole("admin")) return;
      const reqId = btn.dataset.reqId;
      const act = btn.dataset.reqAct;
      const cotId = btn.dataset.cotId;
      const solEmail = btn.dataset.solEmail;
      const solUid = btn.dataset.solUid;
      try {
        if (act === "approve") {
          if (mode === "CLOUD") {
            const cotRef = db.collection("sd_cotizaciones").doc(cotId);
            const snap = await cotRef.get();
            if (snap.exists) {
              const cur = Array.isArray(snap.data().permisoEdicionPara) ? [...snap.data().permisoEdicionPara] : [];
              if (solEmail && !cur.includes(solEmail)) cur.push(solEmail);
              if (solUid && !cur.includes(solUid)) cur.push(solUid);
              await cotRef.update({ permisoEdicionPara: cur, updatedAt: new Date().toISOString() });
            }
            await db.collection("erp_solicitudes_edicion").doc(reqId).update({
              estado: "Aprobada", aprobadoPor: currentUser.email, updatedAt: new Date().toISOString()
            });
          } else {
            const cots = readLocal("sd_cotizaciones").map(c => {
              if (String(c.id) !== String(cotId)) return c;
              const cur = Array.isArray(c.permisoEdicionPara) ? [...c.permisoEdicionPara] : [];
              if (solEmail && !cur.includes(solEmail)) cur.push(solEmail);
              return { ...c, permisoEdicionPara: cur };
            });
            writeLocal("sd_cotizaciones", cots);
            writeLocal("erp_solicitudes_edicion", readLocal("erp_solicitudes_edicion").map(r => r.id === reqId ? { ...r, estado: "Aprobada" } : r));
          }
          toast(`Permiso aprobado para ${solEmail}`, "ok");
        } else {
          if (mode === "CLOUD") {
            await db.collection("erp_solicitudes_edicion").doc(reqId).update({
              estado: "Rechazada", aprobadoPor: currentUser.email, updatedAt: new Date().toISOString()
            });
          } else {
            writeLocal("erp_solicitudes_edicion", readLocal("erp_solicitudes_edicion").map(r => r.id === reqId ? { ...r, estado: "Rechazada" } : r));
          }
          toast("Solicitud rechazada", "warn");
        }
        loadAdminRequestsTable();
      } catch (err) {
        alert("Error procesando solicitud:\n" + (err.message || err));
      }
    });
  }

  async function loadAdminUsersTable() {
    const tbody = document.getElementById("nxAdminUsersTbody");
    if (!tbody) return;
    try {
      const list = mode === "CLOUD"
        ? (await db.collection("erp_usuarios").get()).docs.map(d => ({ uid: d.id, ...d.data() }))
        : readLocal("erp_usuarios");
      list.sort((a, b) => (a.nombre || a.email || "").localeCompare(b.nombre || b.email || ""));
      tbody.innerHTML = list.length ? list.map(u => {
        const uid = u.uid || u.id;
        const active = u.activo !== false;
        return `
          <tr>
            <td>
              <strong>${esc(u.nombre || "-")}</strong>${uid === currentUser?.uid ? ` <span style="font-size:10px;color:#38bdf8;">(Tú)</span>` : ""}${u.preReg ? ` <span style="font-size:10px;color:#fbbf24;">(Pendiente 1er ingreso)</span>` : ""}
              <div style="font-size:11px;color:var(--text-muted);font-family:var(--font-mono);">${esc(u.email || "")}</div>
            </td>
            <td>
              <select class="nx-auth-inp" style="padding:5px 8px;font-size:12px;width:auto;" data-u-role="${esc(uid)}">
                ${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${u.rol === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}
              </select>
            </td>
            <td>
              <span class="badge ${active ? "badge-ok" : "badge-danger"}">${active ? "Activo" : "Bloqueado"}</span>
            </td>
            <td>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                ${uid !== currentUser?.uid ? `<button type="button" class="btn btn-sm" data-u-toggle="${esc(uid)}" data-next="${active ? "0" : "1"}">${active ? "Desactivar" : "Activar"}</button>` : ""}
                ${mode === "CLOUD" && u.email ? `<button type="button" class="btn btn-sm btn-info" data-u-reset="${esc(u.email)}" title="Enviar correo para restablecer contraseña">Clave</button>` : ""}
              </div>
            </td>
          </tr>
        `;
      }).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:18px;">Sin usuarios registrados.</td></tr>`;
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="4" style="color:var(--danger);padding:14px;">Error cargando usuarios: ${esc(err.message || err)}</td></tr>`;
    }
  }

  async function loadAdminRequestsTable() {
    const tbody = document.getElementById("nxAdminReqsTbody");
    if (!tbody) return;
    try {
      const list = mode === "CLOUD"
        ? (await db.collection("erp_solicitudes_edicion").orderBy("createdAt", "desc").limit(40).get()).docs.map(d => ({ id: d.id, ...d.data() }))
        : readLocal("erp_solicitudes_edicion");
      tbody.innerHTML = list.length ? list.map(r => {
        const isPend = (r.estado || "Pendiente") === "Pendiente";
        return `
          <tr>
            <td>
              <strong style="font-family:var(--font-mono);color:var(--accent);">${esc(r.cotizacionCodigo)}</strong>
              <div style="font-size:11px;color:var(--text-muted);">${esc(r.cliente || "")}</div>
            </td>
            <td><strong>${esc(r.solicitanteNombre || r.solicitanteEmail)}</strong><div style="font-size:10.5px;color:var(--text-muted);">${esc(r.solicitanteEmail)}</div></td>
            <td style="font-size:11.5px;">${esc(r.duenoNombre || r.duenoEmail || "-")}</td>
            <td style="font-size:11.5px;max-width:200px;">${esc(r.motivo || "-")}</td>
            <td>
              ${isPend ? `
                <div style="display:flex;gap:5px;">
                  <button type="button" class="btn btn-sm btn-ok" data-req-act="approve" data-req-id="${esc(r.id)}" data-cot-id="${esc(r.cotizacionId)}" data-sol-email="${esc(r.solicitanteEmail)}" data-sol-uid="${esc(r.solicitanteUid || "")}">Aprobar</button>
                  <button type="button" class="btn btn-sm btn-danger" data-req-act="reject" data-req-id="${esc(r.id)}" data-cot-id="${esc(r.cotizacionId)}" data-sol-email="${esc(r.solicitanteEmail)}" data-sol-uid="${esc(r.solicitanteUid || "")}">Rechazar</button>
                </div>
              ` : `<span class="badge ${r.estado === "Aprobada" ? "badge-ok" : "badge-danger"}">${esc(r.estado)}</span>`}
            </td>
          </tr>
        `;
      }).join("") : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:18px;">No hay solicitudes de edición registradas.</td></tr>`;
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" style="color:var(--danger);padding:14px;">Error cargando solicitudes: ${esc(err.message || err)}</td></tr>`;
    }
  }

  function openAdminUsersModal(defaultTab = "users") {
    if (!hasRole("admin")) return toast("Solo el Administrador tiene acceso a este panel", "warn");
    document.getElementById("nxModalAdminUsers").classList.add("open");
    const tabBtn = document.querySelector(`[data-nxtab="${defaultTab}"]`) || document.querySelector('[data-nxtab="users"]');
    tabBtn?.click();
  }

  function updateAdminReqBadges(count) {
    pendingEditRequestsCount = count;
    ["nxTopReqBadge", "nxTabReqBadge"].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = count;
        el.classList.toggle("show", count > 0);
      }
    });
  }

  function startAdminRequestsWatcher() {
    if (!hasRole("admin")) return;
    if (mode === "CLOUD" && db) {
      if (adminReqBadgeUnsub) try { adminReqBadgeUnsub(); } catch {}
      adminReqBadgeUnsub = db.collection("erp_solicitudes_edicion")
        .where("estado", "==", "Pendiente")
        .onSnapshot(
          (snap) => updateAdminReqBadges(snap.size),
          () => {}
        );
    } else {
      const cnt = readLocal("erp_solicitudes_edicion").filter(r => r.estado === "Pendiente").length;
      updateAdminReqBadges(cnt);
    }
  }

  function applyRoleNavigationAndTopbar() {
    if (!currentUser) return;
    const roleDef = ROLES[currentUser.rol] || ROLES.tecnico;

    // Filtrar links del sidebar según rol
    document.querySelectorAll("#erpSidebar .nav-link[data-mod]").forEach(a => {
      const mod = a.dataset.mod;
      a.style.display = canAccessModule(mod) ? "" : "none";
    });
    // Ocultar secciones vacías en sidebar
    document.querySelectorAll("#erpSidebar .nav-section").forEach(sec => {
      let next = sec.nextElementSibling;
      let hasVisible = false;
      while (next && !next.classList.contains("nav-section") && !next.classList.contains("sidebar-footer")) {
        if (next.classList.contains("nav-link") && next.style.display !== "none") hasVisible = true;
        next = next.nextElementSibling;
      }
      sec.style.display = hasVisible ? "" : "none";
    });
    // Filtrar atajos del footer según rol
    document.querySelectorAll("#erpSidebar .sidebar-kbd[data-mod]").forEach(k => {
      k.style.display = canAccessModule(k.dataset.mod) ? "" : "none";
    });

    // Actualizar pill de usuario + botón Admin + botón Salir en Topbar
    const uPill = document.getElementById("nxUserPill");
    if (uPill) {
      uPill.innerHTML = `<span class="nx-role-dot" style="background:${roleDef.color};"></span><span>${esc(currentUser.nombre || currentUser.email)} · <strong>${esc(roleDef.label)}</strong></span>`;
      uPill.style.display = "inline-flex";
    }
    const adminBtn = document.getElementById("nxAdminUsersBtn");
    if (adminBtn) adminBtn.style.display = hasRole("admin") ? "inline-flex" : "none";
    const outBtn = document.getElementById("nxLogoutBtn");
    if (outBtn) outBtn.style.display = "inline-flex";
  }

  function showAccessDenied(user) {
    const overlay = document.getElementById("nxAuthOverlay");
    const loginCard = document.getElementById("nxLoginCard");
    const deniedCard = document.getElementById("nxDeniedCard");
    const roleDef = ROLES[user.rol] || { label: user.rol, home: "tecnico.html" };

    overlay.classList.remove("hidden");
    loginCard.style.display = "none";
    deniedCard.style.display = "flex";
    document.getElementById("nxDeniedMsg").innerHTML =
      `Hola <strong>${esc(user.nombre || user.email)}</strong>. Tu rol <strong>${esc(roleDef.label)}</strong> no tiene acceso al módulo <strong>${esc(MODULE_LABELS[activeModuleGlobal] || activeModuleGlobal)}</strong>.`;

    let linksHtml = "";
    if (user.rol === "tecnico") {
      linksHtml = `
        <a href="tecnico.html" class="nx-btn-primary-lk">Portal del Técnico (Informes)</a>
        <a href="consulta_tecnico.html" class="nx-btn-primary-lk" style="background:#34d399;">Consultar Servicios Cerrados</a>
      `;
    } else {
      linksHtml = `<a href="${esc(roleDef.home)}" class="nx-btn-primary-lk">Ir a mi módulo (${esc(roleDef.label)})</a>`;
    }
    linksHtml += `<button type="button" id="nxDeniedLogoutBtn" class="nx-btn-sec-lk">Cerrar sesión</button>`;
    document.getElementById("nxDeniedLinks").innerHTML = linksHtml;
    document.getElementById("nxDeniedLogoutBtn").addEventListener("click", logout);
  }

  function applyAuthenticatedUser(user) {
    currentUser = user;
    const overlay = document.getElementById("nxAuthOverlay");
    const loginCard = document.getElementById("nxLoginCard");
    const deniedCard = document.getElementById("nxDeniedCard");

    if (user.activo === false) {
      overlay.classList.remove("hidden");
      loginCard.style.display = "none";
      deniedCard.style.display = "flex";
      document.getElementById("nxDeniedMsg").textContent = "Tu cuenta ha sido desactivada por el Administrador.";
      document.getElementById("nxDeniedLinks").innerHTML = `<button type="button" id="nxDeniedLogoutBtn" class="nx-btn-sec-lk">Cerrar sesión</button>`;
      document.getElementById("nxDeniedLogoutBtn").addEventListener("click", logout);
      return;
    }

    applyRoleNavigationAndTopbar();

    if (!canAccessModule(activeModuleGlobal, user)) {
      showAccessDenied(user);
      return;
    }

    overlay.classList.add("hidden");
    loginCard.style.display = "flex";
    deniedCard.style.display = "none";

    flushPendingSubscriptions();
    if (user.rol === "admin") startAdminRequestsWatcher();
    notifyAuthReady(user);
  }

  async function logout() {
    detachAllCloudSubscriptions();
    currentUser = null;
    if (mode === "CLOUD" && auth) {
      try { await auth.signOut(); } catch {}
    } else {
      try { localStorage.removeItem(LOCAL_SESSION_KEY); } catch {}
    }
    window.location.reload();
  }

  async function startAuthFlow() {
    installSecurityOverlays();
    const modeTag = document.getElementById("nxAuthModeTag");
    const overlay = document.getElementById("nxAuthOverlay");

    if (mode !== "CLOUD") {
      modeTag.textContent = "Modo Local";
      const saved = (() => {
        try { return JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY) || "null"); } catch { return null; }
      })();
      if (saved && saved.rol && ROLES[saved.rol]) {
        applyAuthenticatedUser(saved);
      } else {
        document.getElementById("nxLoginForm").style.display = "none";
        document.getElementById("nxResetPassBtn").style.display = "none";
        document.getElementById("nxLocalRolePicker").style.display = "flex";
        overlay.classList.remove("hidden");
      }
      return;
    }

    const okAuth = await ensureFirebaseAuthSDK();
    if (!okAuth || !auth) {
      // Sin señal (ej: tecnico.html offline): usar último perfil cacheado si es Portal del Técnico
      const cached = (() => {
        try { return JSON.parse(localStorage.getItem("nexus_last_cloud_user_v4") || "null"); } catch { return null; }
      })();
      if (activeModuleGlobal === "APP" && cached && canAccessModule("APP", cached)) {
        applyAuthenticatedUser(cached);
        return;
      }
      modeTag.textContent = "Sin conexión a Auth";
      document.getElementById("nxAuthErr").textContent = "No se pudo cargar Firebase Auth. Verifica tu conexión a internet.";
      document.getElementById("nxAuthErr").classList.add("show");
      return;
    }

    modeTag.textContent = "Firebase Auth";
    auth.onAuthStateChanged(async (fbUser) => {
      if (!fbUser) {
        detachAllCloudSubscriptions();
        currentUser = null;
        overlay.classList.remove("hidden");
        document.getElementById("nxLoginCard").style.display = "flex";
        document.getElementById("nxDeniedCard").style.display = "none";
        // Mostrar botón de bootstrap inicial solo si no hay usuarios o si las reglas permiten verificar
        try {
          const snap = await db.collection("erp_usuarios").limit(1).get();
          document.getElementById("nxBootstrapWrap").style.display = snap.empty ? "flex" : "none";
        } catch {
          // Si Firestore bloquea lectura sin auth, mostramos opción discreta por si es el primer arranque
          document.getElementById("nxBootstrapWrap").style.display = "flex";
        }
        return;
      }

      try {
        const profile = await loadOrBootstrapUserProfile(fbUser);
        if (!profile) {
          overlay.classList.remove("hidden");
          document.getElementById("nxLoginCard").style.display = "none";
          document.getElementById("nxDeniedCard").style.display = "flex";
          document.getElementById("nxDeniedMsg").textContent =
            `Tu cuenta (${fbUser.email}) inició sesión en Firebase, pero aún no tiene un rol asignado en NEXUS ERP. Pídele al Administrador que te registre en "Usuarios y Permisos".`;
          document.getElementById("nxDeniedLinks").innerHTML = `<button type="button" id="nxDeniedLogoutBtn" class="nx-btn-sec-lk">Cerrar sesión</button>`;
          document.getElementById("nxDeniedLogoutBtn").addEventListener("click", logout);
          return;
        }
        try { localStorage.setItem("nexus_last_cloud_user_v4", JSON.stringify(profile)); } catch {}
        applyAuthenticatedUser(profile);
      } catch (err) {
        console.error("Error cargando perfil de usuario:", err);
        overlay.classList.remove("hidden");
        document.getElementById("nxAuthErr").textContent = "Error verificando perfil en Firestore: " + (err.message || err);
        document.getElementById("nxAuthErr").classList.add("show");
      }
    });
  }

  // --- Gestión de tema Claro / Oscuro ---
  function getTheme() {
    return document.documentElement.getAttribute("data-theme") || "dark";
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(THEME_KEY, next); } catch {}
    const btn = document.getElementById("erpThemeBtn");
    if (btn) {
      btn.innerHTML = next === "light" ? ICONS.MOON : ICONS.SUN;
      btn.title = next === "light" ? "Cambiar a modo oscuro" : "Cambiar a modo claro";
    }
    window.dispatchEvent(new CustomEvent("nexus-theme-change", { detail: { theme: next } }));
  }

  // --- Inicialización de Layout + Seguridad ---
  function init(activeModule = "HOME") {
    connectDB();
    installModalGuard();
    activeModuleGlobal = resolveEffectiveModule(activeModule);

    const mainNav = [
      { id: "HOME", label: "Panel Ejecutivo", code: "HOME", href: "index.html" }
    ];
    const opNav = [
      { id: "MM", label: "Materiales y Bodega",   code: "MM", href: "mm.html" },
      { id: "PM", label: "Mantenimiento (OT)",    code: "PM", href: "pm.html" },
      { id: "PL", label: "Planificación y Agenda", code: "PL", href: "planificacion.html" },
      { id: "CS", label: "Servicio Técnico",      code: "CS", href: "cs.html" },
      { id: "TECH_LOOKUP", label: "Servicios Cerrados", code: "TEC01", href: "consulta_tecnico.html" },
      { id: "APP", label: "Portal Técnico",       code: "APP", href: "tecnico.html" }
    ];
    const bizNav = [
      { id: "CLI", label: "Clientes y Sucursales", code: "SD03", href: "sd.html?tab=clientes" },
      { id: "SD",  label: "Ventas y Cotiz.",       code: "SD",   href: "sd.html" },
      { id: "FI",  label: "Finanzas y Flujo",      code: "FI",   href: "fi.html" }
    ];

    const isCliTabActive = activeModuleGlobal === "SD" && window.location.search.includes("tab=clientes");
    const renderNavLinks = (list) => list.map(n => {
      const isActive = (n.id === "CLI" && isCliTabActive) ||
        (n.id === "SD" && activeModuleGlobal === "SD" && !isCliTabActive) ||
        (n.id !== "CLI" && n.id !== "SD" && activeModuleGlobal === n.id);
      return `
      <a href="${n.href}" class="nav-link ${isActive ? 'active' : ''}" data-mod="${n.id}">
        <span class="nav-link-left">
          ${ICONS[n.id] || ""}
          <span>${n.label}</span>
        </span>
        <span class="nav-code">${n.code}</span>
      </a>
    `;
    }).join("");

    const sidebarHTML = `
      <div class="erp-sidebar-overlay" id="erpNavOverlay"></div>
      <aside class="erp-sidebar" id="erpSidebar">
        <a href="index.html" class="erp-brand">
          <div class="erp-logo">NX</div>
          <div>
            <h1>${esc(ERP_CONFIG.appName)}</h1>
            <span>${esc(ERP_CONFIG.appSubtitle)}</span>
          </div>
        </a>

        <div class="nav-section">Principal</div>
        ${renderNavLinks(mainNav)}

        <div class="nav-section">Operaciones</div>
        ${renderNavLinks(opNav)}

        <div class="nav-section">Comercial y Finanzas</div>
        ${renderNavLinks(bizNav)}

        <div class="sidebar-footer">
          <div style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.6px;font-weight:700;">Atajos rápidos</div>
          <div class="sidebar-shortcuts">
            <a class="sidebar-kbd" data-mod="MM" href="mm.html?action=new">MM01</a>
            <a class="sidebar-kbd" data-mod="PM" href="pm.html?action=new">PM01</a>
            <a class="sidebar-kbd" data-mod="PL" href="planificacion.html?tab=dia">PL02</a>
            <a class="sidebar-kbd" data-mod="CS" href="cs.html?action=new-report">CS01</a>
            <a class="sidebar-kbd" data-mod="APP" href="tecnico.html" title="Portal para técnicos en terreno">APP</a>
            <a class="sidebar-kbd" data-mod="TECH_LOOKUP" href="consulta_tecnico.html" title="Buscar servicios cerrados">TEC01</a>
            <a class="sidebar-kbd" data-mod="SD" href="sd.html?action=new">SD01</a>
            <a class="sidebar-kbd" data-mod="FI" href="fi.html?action=new">FI01</a>
          </div>
          <div class="sidebar-clock">
            <span id="erpClockDate">--/--</span>
            <strong id="erpClockTime" style="color:var(--accent);">--:--</strong>
          </div>
        </div>
      </aside>
    `;

    const badgeStatus = mode === "CLOUD"
      ? `<span class="badge badge-ok badge-live" title="Sincronizado en vivo con Firebase Firestore">Cloud</span>`
      : `<span class="badge badge-warn" title="Almacenamiento local del navegador">Local</span>`;

    const currentTheme = getTheme();
    const topbarHTML = `
      <header class="erp-topbar">
        <div class="topbar-left">
          <button type="button" class="mobile-menu-btn" id="erpMobileMenuBtn" aria-label="Abrir menú">${ICONS.MENU}</button>
          <div class="cmd-box">
            <form id="erpCmdForm" class="cmd-wrapper" autocomplete="off">
              ${ICONS.SEARCH}
              <input id="erpCmdInput" class="cmd-input" placeholder="Ir a transacción o buscar módulo (ej: PM02, SD01, PL05)..." />
              <span class="cmd-hint">Ctrl + K</span>
            </form>
            <div id="erpCmdSuggest" class="cmd-suggest"></div>
          </div>
        </div>
        <div class="topbar-right">
          <span class="nx-user-pill" id="nxUserPill" style="display:none;"></span>
          <button type="button" class="nx-admin-btn" id="nxAdminUsersBtn" style="display:none;" title="Gestionar usuarios, roles y solicitudes">
            ${ICONS.SHIELD}
            <span>Usuarios</span>
            <span class="nx-req-dot" id="nxTopReqBadge">0</span>
          </button>
          <button type="button" class="icon-btn" id="erpThemeBtn" title="${currentTheme === 'light' ? 'Cambiar a modo oscuro' : 'Cambiar a modo claro'}">
            ${currentTheme === "light" ? ICONS.MOON : ICONS.SUN}
          </button>
          <button type="button" class="icon-btn" id="nxLogoutBtn" style="display:none;" title="Cerrar sesión">${ICONS.LOGOUT}</button>
          ${badgeStatus}
        </div>
      </header>
    `;

    const mainEl = document.querySelector(".erp-main");
    if (mainEl && !document.getElementById("erpSidebar")) {
      document.body.insertAdjacentHTML("afterbegin", sidebarHTML);
      mainEl.insertAdjacentHTML("afterbegin", topbarHTML);
    }

    if (!document.getElementById("erpToast")) {
      document.body.insertAdjacentHTML("beforeend", `<div id="erpToast" class="erp-toast"></div>`);
    }

    // Reloj en vivo
    const updateClock = () => {
      const now = new Date();
      const dEl = document.getElementById("erpClockDate");
      const tEl = document.getElementById("erpClockTime");
      if (dEl) dEl.textContent = now.toLocaleDateString("es-CL", { weekday: "short", day: "2-digit", month: "short" });
      if (tEl) tEl.textContent = now.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });
    };
    updateClock();
    clearInterval(clockTimer);
    clockTimer = setInterval(updateClock, 20000);

    // Drawer móvil
    const closeNav = () => document.body.classList.remove("nav-open");
    document.getElementById("erpMobileMenuBtn")?.addEventListener("click", () => {
      document.body.classList.toggle("nav-open");
    });
    document.getElementById("erpNavOverlay")?.addEventListener("click", closeNav);

    // Tema, Admin y Logout
    document.getElementById("erpThemeBtn")?.addEventListener("click", () => {
      applyTheme(getTheme() === "light" ? "dark" : "light");
    });
    document.getElementById("nxAdminUsersBtn")?.addEventListener("click", () => {
      openAdminUsersModal(pendingEditRequestsCount > 0 ? "requests" : "users");
    });
    document.getElementById("nxLogoutBtn")?.addEventListener("click", () => {
      if (confirm("¿Cerrar tu sesión en NEXUS ERP?")) logout();
    });

    // Paleta de comandos filtrada por rol
    const form = document.getElementById("erpCmdForm");
    const input = document.getElementById("erpCmdInput");
    const sugBox = document.getElementById("erpCmdSuggest");

    function getAllowedCmdItems() {
      return CMD_ITEMS.filter(it => canAccessModule(it.mod));
    }

    function renderSuggestions(raw) {
      if (!sugBox) return;
      const q = (raw || "").trim().toLowerCase();
      const allowed = getAllowedCmdItems();
      const matches = !q
        ? allowed.slice(0, 8)
        : allowed.filter(it =>
            it.code.toLowerCase().includes(q) ||
            it.label.toLowerCase().includes(q) ||
            it.keys.includes(q)
          ).slice(0, 8);
      if (!matches.length) { sugBox.classList.remove("open"); return; }
      sugBox.innerHTML = matches.map(it => `
        <a href="${it.href}" class="cmd-sug-item">
          <span>${esc(it.label)}</span>
          <span>${esc(it.code)}</span>
        </a>
      `).join("");
      sugBox.classList.add("open");
    }

    input?.addEventListener("focus", () => renderSuggestions(input.value));
    input?.addEventListener("input", () => renderSuggestions(input.value));
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".cmd-box")) sugBox?.classList.remove("open");
    });

    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = input.value.trim();
      const cmd = raw.toUpperCase();
      if (!cmd) return;
      const allowed = getAllowedCmdItems();
      const exact = allowed.find(it => it.code === cmd);
      if (exact) { window.location.href = exact.href; return; }
      if (TRANSACTIONS[cmd]) {
        return toast(`Tu rol no tiene acceso a "${cmd}"`, "warn");
      }
      const lower = raw.toLowerCase();
      const best = allowed.find(it => it.label.toLowerCase().includes(lower) || it.keys.includes(lower));
      if (best) window.location.href = best.href;
      else toast(`Transacción "${cmd}" no disponible para tu rol`, "warn");
    });

    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input?.focus();
        input?.select();
      }
    });

    // Arrancar verificación de autenticación y permisos
    startAuthFlow();
  }

  // Datos iniciales de demostración (solo en modo LOCAL sin Firebase)
  async function seedDemoIfEmpty() {
    if (mode !== "LOCAL") return;
    if (localStorage.getItem(PREFIX + "seeded")) return;
    const demoPrev = currentUser;
    if (!currentUser) currentUser = { uid: "seed", email: "seed@local", nombre: "Sistema", rol: "admin", activo: true };
    try {
      await add("mm_materiales", { codigo: "REP-101", nombre: "Sensor de Temperatura PT100", categoria: "Repuestos", stock: 3, stockMin: 5, costo: 42000 });
      await add("mm_materiales", { codigo: "REP-102", nombre: "Correa Transmisión Industrial", categoria: "Repuestos", stock: 14, stockMin: 4, costo: 18500 });
      await add("pm_ordenes", { codigo: "OT-1001", equipo: "Horno Rotativo #02", cliente: "Planta Central", tecnico: "Equipo Técnico", estado: "Finalizada", estadoPlanificacion: "Ejecutado", costoRepuestos: 42000, manoObra: 85000 });
      await add("sd_cotizaciones", { codigo: "COT-204", cliente: "Planta Central", refOT: "OT-1001", total: 195000, estado: "Aprobada" });
      await add("fi_movimientos", { codigo: "MOV-501", tipo: "Ingreso", categoria: "Facturación SD", descripcion: "Pago COT-204", monto: 195000, fecha: new Date().toISOString().slice(0, 10) });
      await add("erp_audit", { modulo: "SISTEMA", mensaje: "Base local de prueba lista", refId: "INIT" });
      localStorage.setItem(PREFIX + "seeded", "1");
    } finally {
      currentUser = demoPrev;
    }
  }

  // Utilidades de formato y exportación
  function formatCLP(n) {
    return new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(Number(n) || 0);
  }

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, m => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[m]));
  }

  function toast(msg, type = "info") {
    const el = document.getElementById("erpToast");
    if (!el) return;
    el.textContent = msg;
    el.className = "erp-toast show" + (type === "ok" ? " toast-ok" : type === "warn" ? " toast-warn" : type === "danger" ? " toast-danger" : "");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 3400);
  }

  function exportCSV(filename, rows) {
    if (!rows.length) return toast("No hay datos para exportar", "warn");
    const keys = Object.keys(rows[0]);
    const csv = [
      keys.join(";"),
      ...rows.map(r => keys.map(k => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(";"))
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  return {
    ROLES, init, subscribe, getAll, add, update, remove, seedDemoIfEmpty,
    formatCLP, esc, toast, exportCSV, applyTheme, getTheme, getMode: () => mode,
    getCurrentUser, getRole, hasRole, can, canAccessModule, canEditCotizacion,
    requestCotizacionEdit, onAuthReady, waitForAuth, openAdminUsersModal, logout
  };
})();
