"use strict";
/* ============================================================
   DJ FÁCIL — Aplicación para principiantes
   Todo se procesa en local con la Web Audio API.
   Organización del código:
     1) Utilidades            4) Biblioteca
     2) Motor de audio        5) Crossfader y Auto-Mezcla
     3) Platos (Deck A y B)   6) Auto-DJ y Grabación
   ============================================================ */

/* ---------- 1) Utilidades ---------- */
const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const formatearTiempo = (segundos) => {
  if (!isFinite(segundos) || segundos < 0) segundos = 0;
  const m = Math.floor(segundos / 60), s = Math.floor(segundos % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

/* ---------- Estado global ---------- */
let ctx = null;              // AudioContext (se crea con el primer gesto del usuario)
let master = null;           // Ganancia general
let reverb = null;           // Convolver global para el efecto de sala (transiciones pro)
let destinoGrabacion = null; // MediaStreamDestination para grabar la mezcla
const biblioteca = [];       // [{ id, archivo, nombre, duracion }]
let idContador = 1;

/* ============================================================
   2) MOTOR DE AUDIO
   Cadena de cada plato:
   fuente → Bajos → Medios → Agudos → Volumen → Crossfader → Master
   ============================================================ */
function asegurarAudio() {
  if (ctx) { if (ctx.state === "suspended") ctx.resume(); return; }
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain();
  master.gain.value = 0.9;
  master.connect(ctx.destination);
  destinoGrabacion = ctx.createMediaStreamDestination();
  master.connect(destinoGrabacion);

  // Reverb global (sala) para los efectos de las transiciones profesionales
  reverb = ctx.createConvolver();
  reverb.buffer = crearImpulsoReverb();
  const retornoReverb = ctx.createGain();
  retornoReverb.gain.value = 0.85;
  reverb.connect(retornoReverb); retornoReverb.connect(master);

  // Crear los nodos de audio de ambos platos leyendo los valores de la pantalla
  [platoA, platoB].forEach((p) => {
    p.nodoBajos = crearFiltro("lowshelf", 200, p.els.bajos.value);
    p.nodoMedios = crearFiltro("peaking", 1000, p.els.medios.value);
    p.nodoAgudos = crearFiltro("highshelf", 4000, p.els.agudos.value);
    // Filtro pasa-bajos para barridos (sweeps) de DJ en transiciones pro
    p.nodoFiltro = ctx.createBiquadFilter();
    p.nodoFiltro.type = "lowpass"; p.nodoFiltro.frequency.value = 18000; p.nodoFiltro.Q.value = 0.7;
    p.nodoVolumen = ctx.createGain();
    p.nodoVolumen.gain.value = p.els.volumen.value / 100;
    p.analizador = ctx.createAnalyser(); // alimenta el VU meter del plato
    p.analizador.fftSize = 256;
    p.nodoCross = ctx.createGain(); // ganancia del crossfader (por plato)
    // Echo (delay con retroalimentación) y envío a reverb: ganancia 0 en uso normal
    p.retardo = ctx.createDelay(2); p.retardo.delayTime.value = 0.34;
    const retro = ctx.createGain(); retro.gain.value = 0.38;
    p.retardo.connect(retro); retro.connect(p.retardo);
    const retornoEco = ctx.createGain(); retornoEco.gain.value = 0.9;
    p.retardo.connect(retornoEco); retornoEco.connect(master); // la cola suena aunque el crossfader ya pasó
    p.envioEco = ctx.createGain(); p.envioEco.gain.value = 0;
    p.envioReverb = ctx.createGain(); p.envioReverb.gain.value = 0;
    p.nodoBajos.connect(p.nodoMedios);
    p.nodoMedios.connect(p.nodoAgudos);
    p.nodoAgudos.connect(p.nodoFiltro);
    p.nodoFiltro.connect(p.nodoVolumen);
    p.nodoFiltro.connect(p.envioEco); p.envioEco.connect(p.retardo);
    p.nodoFiltro.connect(p.envioReverb); p.envioReverb.connect(reverb);
    p.nodoVolumen.connect(p.analizador);
    p.analizador.connect(p.nodoCross);
    p.nodoCross.connect(master);
  });

  aplicarCrossfader(Number($("crossfader").value) / 100);
  $("btnGrabar").disabled = false;
  actualizarBotonAutoMezcla();
}

/* Respuesta de impulso sintética (ruido con decaimiento) para la reverb */
function crearImpulsoReverb(duracion = 1.8) {
  const sr = ctx.sampleRate, len = Math.floor(sr * duracion);
  const buffer = ctx.createBuffer(2, len, sr);
  for (let canal = 0; canal < 2; canal++) {
    const datos = buffer.getChannelData(canal);
    for (let i = 0; i < len; i++) datos[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
  }
  return buffer;
}

/* Rampa lineal con Web Audio: desde/hasta en tiempo absoluto (s) */
function rampaAudio(param, desde, hasta, instante, duracion) {
  param.cancelScheduledValues(instante);
  param.setValueAtTime(desde, instante);
  param.linearRampToValueAtTime(hasta, instante + Math.max(0.01, duracion));
}

/* Crea un filtro de ecualizador con la ganancia indicada (dB) */
function crearFiltro(tipo, frecuencia, gananciaDb) {
  const f = ctx.createBiquadFilter();
  f.type = tipo; f.frequency.value = frecuencia; f.gain.value = Number(gananciaDb);
  return f;
}

/* ============================================================
   3) PLATOS (Deck A y Deck B)
   ============================================================ */
function crearPlato(clave) {
  // Referencias a los elementos de la pantalla de este plato
  const els = {
    nombre: $(`nombre${clave}`), onda: $(`onda${clave}`), actual: $(`actual${clave}`),
    duracion: $(`duracion${clave}`), progreso: $(`progreso${clave}`),
    play: $(`btnPlay${clave}`), reiniciar: $(`btnReiniciar${clave}`),
    volumen: $(`volumen${clave}`), volumenValor: $(`volumenValor${clave}`),
    bajos: $(`bajos${clave}`), bajosValor: $(`bajosValor${clave}`),
    medios: $(`medios${clave}`), mediosValor: $(`mediosValor${clave}`),
    agudos: $(`agudos${clave}`), agudosValor: $(`agudosValor${clave}`),
    tempo: $(`tempo${clave}`), tempoValor: $(`tempoValor${clave}`),
    punto: $(`punto${clave}`), vinilo: $(`vinilo${clave}`),
    vu: $(`vu${clave}`), bpm: $(`bpm${clave}`), fx: $(`fx${clave}`), rango: $(`rango${clave}`),
  };
  const plato = {
    clave, els,
    buffer: null,         // audio decodificado
    picos: null,          // forma de onda precalculada para dibujar
    fuente: null,         // nodo que reproduce el buffer
    reproduciendo: false,
    desplazamiento: 0,    // posición en segundos cuando está pausado
    inicioCtx: 0,         // tiempo del AudioContext al pulsar Play
    tempo: 1,             // 1 = velocidad normal
    nodoBajos: null, nodoMedios: null, nodoAgudos: null, nodoVolumen: null, nodoCross: null,
    nodoFiltro: null, analizador: null, retardo: null, envioEco: null, envioReverb: null,
    bpm: null, intro: null, _datosVu: null,
  };
  conectarControles(plato);
  return plato;
}

const platoA = crearPlato("A");
const platoB = crearPlato("B");
const platos = { A: platoA, B: platoB };
const otroPlato = (p) => (p === platoA ? platoB : platoA);

/* Posición actual de reproducción en segundos */
function posicion(plato) {
  if (!plato.buffer) return 0;
  if (plato.reproduciendo && plato.fuente) {
    return clamp(plato.desplazamiento + (ctx.currentTime - plato.inicioCtx) * plato.tempo, 0, plato.buffer.duration);
  }
  return plato.desplazamiento;
}

/* Decodifica un archivo MP3 y lo deja cargado en el plato (en pausa) */
async function cargarEnPlato(plato, archivo, nombreVisible) {
  asegurarAudio();
  detenerFuente(plato);
  plato.reproduciendo = false;
  plato.desplazamiento = 0;
  plato.buffer = null; plato.picos = null; plato.intro = null;
  plato.els.nombre.textContent = "Cargando… " + (nombreVisible || archivo.name);
  try {
    const arrayBuffer = await archivo.arrayBuffer();
    plato.buffer = await decodificarAudio(arrayBuffer);
    plato.picos = calcularPicos(plato.buffer, 420);
  } catch (e) {
    plato.els.nombre.textContent = "No se pudo leer ese archivo de audio.";
    return false;
  }
  plato.els.nombre.textContent = nombreVisible || archivo.name;
  plato.els.duracion.textContent = formatearTiempo(plato.buffer.duration);
  plato.els.play.disabled = false;
  plato.els.reiniciar.disabled = false;
  plato.bpm = estimarBPM(plato.buffer);
  plato.els.bpm.textContent = plato.bpm ? `BPM: ${plato.bpm}` : "BPM: —";
  // Límites musicales (inicio/fin) detectados desde la onda
  plato.intro = analizarIntroOutro(plato.buffer);
  if (plato.els.rango) {
    plato.els.rango.textContent = `Intro: ${formatearTiempo(plato.intro.inicio)} · Fin musical: ${formatearTiempo(plato.intro.fin)}`;
  }
  $(`btnCue${plato.clave}`).disabled = false;
  $(`btnSync${plato.clave}`).disabled = false;
  actualizarInterfaz(plato);
  actualizarBotonAutoMezcla();
  return true;
}

/* Calcula la forma de onda (picos) para dibujarla en el canvas */
function calcularPicos(buffer, cantidad) {
  const datos = buffer.getChannelData(0);
  const tamaño = Math.floor(datos.length / cantidad);
  const picos = new Float32Array(cantidad);
  for (let i = 0; i < cantidad; i++) {
    let max = 0;
    for (let j = 0; j < tamaño; j += 16) { // muestreo rápido
      const v = Math.abs(datos[i * tamaño + j] || 0);
      if (v > max) max = v;
    }
    picos[i] = max;
  }
  return picos;
}

/* Estimación ligera de BPM por autocorrelación del hervor de energía
   (onsets). Suficiente para el botón SYNC en música con pulso claro. */
function estimarBPM(buffer) {
  try {
    const sr = buffer.sampleRate, datos = buffer.getChannelData(0);
    const hop = Math.floor(sr / 100); // envolvente a 100 fps
    const maxMuestras = Math.min(datos.length, sr * 120);
    const energia = [];
    for (let i = 0; i < maxMuestras; i += hop) {
      let suma = 0, cuenta = 0;
      for (let j = 0; j < hop; j += 8) { suma += Math.abs(datos[i + j] || 0); cuenta++; }
      energia.push(suma / Math.max(1, cuenta));
    }
    const onset = energia.map((v, i) => (i ? Math.max(0, v - energia[i - 1]) : 0));
    let mejorLag = 50, mejor = -1;
    for (let lag = 33; lag <= 100; lag++) { // 60–180 BPM a 100 fps
      let suma = 0;
      for (let i = lag; i < onset.length; i++) suma += onset[i] * onset[i - lag];
      if (suma > mejor) { mejor = suma; mejorLag = lag; }
    }
    return Math.round((6000 / mejorLag) * 10) / 10;
  } catch (_) { return null; }
}

/* Decodifica audio con compatibilidad total: usa callbacks si el navegador
   no devuelve promesa (Safari/Firefox/Edge antiguos) y promesa si la hay. */
function decodificarAudio(arrayBuffer) {
  return new Promise((resolve, reject) => {
    try {
      const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && typeof p.then === "function") p.then(resolve, reject);
    } catch (e) { reject(e); }
  });
}

/* Envolvente fina (2000 puntos) para analizar la estructura de la onda */
function calcularEnvolvente(buffer, cantidad = 2000) {
  const datos = buffer.getChannelData(0);
  const tam = Math.floor(datos.length / cantidad);
  const env = new Float32Array(cantidad);
  for (let i = 0; i < cantidad; i++) {
    let max = 0;
    for (let j = 0; j < tam; j += 16) {
      const v = Math.abs(datos[i * tam + j] || 0);
      if (v > max) max = v;
    }
    env[i] = max;
  }
  return env;
}

/* Detecta los límites MUSICALES de una canción desde su onda:
   - inicio: primer punto con energía sostenida por encima del 18 % del máximo
     (antes de ahí solo hay silencio o una intro muy floja que un DJ salta).
   - fin: último punto sostenido por encima de ese umbral (antes del outro
     donde la canción se apaga; ahí debe terminar el crossfade, sin cortes).
   Devuelve { inicio, fin } en segundos. */
function analizarIntroOutro(buffer) {
  const env = calcularEnvolvente(buffer, 2000);
  const dur = buffer.duration;
  let max = 0;
  env.forEach((v) => { if (v > max) max = v; });
  if (max <= 0) return { inicio: 0, fin: dur };
  const umbral = max * 0.18;
  const sostenidoHaciaAdelante = (i) => {
    let s = 0, c = 0;
    for (let k = i; k < Math.min(i + 5, env.length); k++) { s += env[k]; c++; }
    return s / Math.max(1, c) > umbral;
  };
  const sostenidoHaciaAtras = (i) => {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - 4); k <= i; k++) { s += env[k]; c++; }
    return s / Math.max(1, c) > umbral;
  };
  let ini = env.length - 1;
  for (let i = 0; i < env.length; i++) {
    if (env[i] > umbral && sostenidoHaciaAdelante(i)) { ini = i; break; }
  }
  let fin = 0;
  for (let i = env.length - 1; i >= 0; i--) {
    if (env[i] > umbral && sostenidoHaciaAtras(i)) { fin = i; break; }
  }
  return { inicio: (ini / env.length) * dur, fin: ((fin + 1) / env.length) * dur };
}

/* Inicia (o reinicia desde la posición guardada) la reproducción */
function reproducir(plato) {
  if (!plato.buffer) return;
  asegurarAudio();
  if (plato.reproduciendo) return;
  if (plato.desplazamiento >= plato.buffer.duration - 0.1) plato.desplazamiento = 0;
  const fuente = ctx.createBufferSource();
  fuente.buffer = plato.buffer;
  fuente.playbackRate.value = plato.tempo;
  fuente.connect(plato.nodoBajos);
  fuente.onended = () => { // fin natural de la canción
    if (plato.fuente === fuente && plato.reproduciendo) {
      plato.reproduciendo = false; plato.fuente = null; plato.desplazamiento = 0;
      actualizarInterfaz(plato);
    }
  };
  plato.fuente = fuente;
  plato.inicioCtx = ctx.currentTime;
  fuente.start(0, plato.desplazamiento);
  plato.reproduciendo = true;
  actualizarInterfaz(plato);
}

/* Detiene el nodo de reproducción sin sonar un clic */
function detenerFuente(plato) {
  if (plato.fuente) {
    plato.fuente.onended = null;
    try { plato.fuente.stop(); } catch (_) { /* ya detenido */ }
    plato.fuente.disconnect();
    plato.fuente = null;
  }
}

/* Pausa conservando la posición actual */
function pausar(plato) {
  if (!plato.reproduciendo) return;
  plato.desplazamiento = posicion(plato);
  detenerFuente(plato);
  plato.reproduciendo = false;
  actualizarInterfaz(plato);
}

/* Salta a una posición (segundos). Si está sonando, reinicia la fuente ahí. */
function irA(plato, segundos) {
  if (!plato.buffer) return;
  plato.desplazamiento = clamp(segundos, 0, plato.buffer.duration);
  if (plato.reproduciendo) {
    detenerFuente(plato);
    plato.reproduciendo = false;
    reproducir(plato);
  }
  actualizarInterfaz(plato);
}

/* Cambia el tempo conservando la posición (playbackRate) */
function aplicarTempo(plato) {
  const porcentaje = Number(plato.els.tempo.value);
  plato.tempo = 1 + porcentaje / 100;
  plato.els.tempoValor.textContent = `${porcentaje > 0 ? "+" : ""}${porcentaje}%`;
  if (plato.reproduciendo) {
    plato.desplazamiento = posicion(plato);
    detenerFuente(plato);
    plato.reproduciendo = false;
    reproducir(plato);
  }
}

/* Dibuja la forma de onda con la parte ya reproducida en color */
function dibujarOnda(plato) {
  const lienzo = plato.els.onda, g = lienzo.getContext("2d");
  const W = lienzo.width, H = lienzo.height;
  g.clearRect(0, 0, W, H);
  g.fillStyle = "#0d1015"; g.fillRect(0, 0, W, H);
  if (!plato.picos || !plato.buffer) {
    g.strokeStyle = "#323a48"; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    g.fillStyle = "#a8b2c1"; g.font = "600 22px system-ui"; g.textAlign = "center";
    g.fillText("Carga un MP3 para ver su onda", W / 2, H / 2 + 8);
    return;
  }
  const pos = posicion(plato), dur = plato.buffer.duration;
  const fracción = dur > 0 ? pos / dur : 0;
  const anchoBarra = W / plato.picos.length;
  const colorA = plato.els.onda.id === "ondaA" ? "#38bdf8" : "#fb923c";
  plato.picos.forEach((pico, i) => {
    const h = Math.max(2, pico * (H - 14));
    g.fillStyle = i / plato.picos.length <= fracción ? colorA : "#46536a";
    g.fillRect(i * anchoBarra, (H - h) / 2, Math.max(1, anchoBarra - 1), h);
  });
  // Límites musicales detectados: zonas que las mezclas omiten (sombreadas)
  // y líneas en el inicio (cian) y el fin musical (rosa).
  if (plato.intro && dur > 0) {
    const xIni = (plato.intro.inicio / dur) * W, xFin = (plato.intro.fin / dur) * W;
    g.fillStyle = "rgba(0,0,0,0.45)";
    g.fillRect(0, 0, xIni, H);
    g.fillRect(xFin, 0, W - xFin, H);
    g.fillStyle = "#22d3ee"; g.fillRect(xIni - 1, 0, 3, H);
    g.fillStyle = "#f472b6"; g.fillRect(xFin - 1, 0, 3, H);
  }
  // Línea de posición
  g.fillStyle = "#ffffff"; g.fillRect(fracción * W - 1, 0, 2, H);
}

/* Actualiza textos, barra de progreso, onda y botón Play/Pausar */
function actualizarInterfaz(plato) {
  const pos = posicion(plato), dur = plato.buffer ? plato.buffer.duration : 0;
  plato.els.actual.textContent = formatearTiempo(pos);
  plato.els.duracion.textContent = formatearTiempo(dur);
  plato.els.progreso.style.width = dur > 0 ? `${(pos / dur) * 100}%` : "0%";
  plato.els.play.textContent = plato.reproduciendo ? "❚❚ Pausar" : "▶ Reproducir";
  plato.els.punto.classList.toggle("encendido", plato.reproduciendo);
  // El vinilo gira como un disco real (33⅓ RPM ≈ 200° por segundo de audio)
  // y el brazo de tono se inclina hacia el disco mientras suena.
  plato.els.vinilo.style.transform = `rotate(${(pos * 200) % 360}deg)`;
  plato.els.vinilo.parentElement.classList.toggle("sonando", plato.reproduciendo);
  // VU meter con el nivel real (RMS) medido por el analizador del plato
  let nivel = 0;
  if (plato.analizador && plato.reproduciendo) {
    if (!plato._datosVu) plato._datosVu = new Float32Array(plato.analizador.fftSize);
    plato.analizador.getFloatTimeDomainData(plato._datosVu);
    let suma = 0;
    for (let i = 0; i < plato._datosVu.length; i++) suma += plato._datosVu[i] * plato._datosVu[i];
    nivel = Math.min(1, Math.sqrt(suma / plato._datosVu.length) * 2.4);
  }
  plato.els.vu.style.width = `${Math.round(nivel * 100)}%`;
  dibujarOnda(plato);
}

/* Conecta todos los controles de un plato con sus eventos */
function conectarControles(plato) {
  const { els } = plato;
  els.play.addEventListener("click", () => (plato.reproduciendo ? pausar(plato) : reproducir(plato)));
  els.reiniciar.addEventListener("click", () => irA(plato, 0));

  // CUE: vuelve al inicio y deja el plato en pausa, listo para arrancar
  $(`btnCue${plato.clave}`).addEventListener("click", () => {
    const sonaba = plato.reproduciendo;
    irA(plato, 0);
    if (sonaba) pausar(plato);
  });

  // SYNC: iguala el tempo de este plato al BPM efectivo del otro (±20 %)
  $(`btnSync${plato.clave}`).addEventListener("click", () => {
    const otro = otroPlato(plato);
    if (!plato.bpm || !otro.bpm) { els.fx.textContent = "SYNC: BPM desconocido"; return; }
    const porcentaje = clamp(Math.round(((otro.bpm * otro.tempo) / plato.bpm - 1) * 100), -20, 20);
    els.tempo.value = porcentaje;
    aplicarTempo(plato);
    els.fx.textContent = `SYNC ${porcentaje > 0 ? "+" : ""}${porcentaje}%`;
  });

  // Cargar MP3 en este plato
  $(`input${plato.clave}`).addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (f) cargarEnPlato(plato, f);
    e.target.value = "";
  });

  // Volumen
  els.volumen.addEventListener("input", () => {
    els.volumenValor.textContent = `${els.volumen.value}%`;
    if (plato.nodoVolumen) plato.nodoVolumen.gain.setTargetAtTime(els.volumen.value / 100, ctx.currentTime, 0.03);
  });

  // Ecualizador (Bajos / Medios / Agudos)
  const conectarEQ = (slider, etiqueta, nodo) => slider.addEventListener("input", () => {
    etiqueta.textContent = `${slider.value} dB`;
    if (plato[nodo]) plato[nodo].gain.setTargetAtTime(Number(slider.value), ctx.currentTime, 0.03);
  });
  conectarEQ(els.bajos, els.bajosValor, "nodoBajos");
  conectarEQ(els.medios, els.mediosValor, "nodoMedios");
  conectarEQ(els.agudos, els.agudosValor, "nodoAgudos");

  // Tempo + Reset
  els.tempo.addEventListener("input", () => aplicarTempo(plato));
  $(`tempoReset${plato.clave}`).addEventListener("click", () => {
    els.tempo.value = 0; aplicarTempo(plato);
  });

  // Scratch en el vinilo: arrastrar en círculo mueve la aguja (360° ≈ 1,8 s)
  let arrastreVinilo = null;
  const anguloVinilo = (e) => {
    const r = els.vinilo.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI;
  };
  els.vinilo.addEventListener("pointerdown", (e) => {
    if (!plato.buffer) return;
    arrastreVinilo = { ultimo: anguloVinilo(e), estabaSonando: plato.reproduciendo };
    if (plato.reproduciendo) pausar(plato); // mientras se "rayas", el audio se detiene
    els.vinilo.setPointerCapture(e.pointerId);
  });
  els.vinilo.addEventListener("pointermove", (e) => {
    if (!arrastreVinilo) return;
    const angulo = anguloVinilo(e);
    let delta = ((angulo - arrastreVinilo.ultimo + 540) % 360) - 180; // -180..180
    arrastreVinilo.ultimo = angulo;
    irA(plato, posicion(plato) + delta * (1.8 / 360));
  });
  const soltarVinilo = () => {
    const estaba = arrastreVinilo && arrastreVinilo.estabaSonando;
    arrastreVinilo = null;
    if (estaba) reproducir(plato); // al soltar, sigue sonando desde la nueva posición
  };
  els.vinilo.addEventListener("pointerup", soltarVinilo);
  els.vinilo.addEventListener("pointercancel", soltarVinilo);
  // Flechas izquierda/derecha sobre el vinilo: saltar ±2 segundos
  els.vinilo.addEventListener("keydown", (e) => {
    if (!plato.buffer) return;
    if (e.key === "ArrowRight") { irA(plato, posicion(plato) + 2); e.preventDefault(); }
    if (e.key === "ArrowLeft") { irA(plato, posicion(plato) - 2); e.preventDefault(); }
  });

  // Clic en la onda para saltar a otra posición
  els.onda.addEventListener("click", (e) => {
    if (!plato.buffer) return;
    const rect = els.onda.getBoundingClientRect();
    irA(plato, ((e.clientX - rect.left) / rect.width) * plato.buffer.duration);
  });
}

/* ============================================================
   4) BIBLIOTECA
   ============================================================ */
function añadirABiblioteca(archivos) {
  [...archivos].forEach((archivo) => {
    if (!archivo.type.startsWith("audio") && !/\.mp3$/i.test(archivo.name)) return;
    const item = { id: idContador++, archivo, nombre: archivo.name, duracion: null };
    biblioteca.push(item);
    guardarItemBiblioteca(item); // persistir el MP3 en IndexedDB
    analizarItemBiblioteca(item); // BPM + intro/outro para emparejar por ritmo
    // Obtener la duración sin decodificar el archivo completo
    const temp = document.createElement("audio");
    temp.preload = "metadata";
    temp.src = URL.createObjectURL(archivo);
    temp.addEventListener("loadedmetadata", () => {
      item.duracion = temp.duration;
      URL.revokeObjectURL(temp.src);
      guardarItemBiblioteca(item); // guardar también la duración
      renderizarBiblioteca();
    }, { once: true });
  });
  renderizarBiblioteca();
}

/* Análisis en cola (de una en una) de cada canción añadida a la biblioteca:
   estima BPM e intro/outro desde la onda y los guarda con la pista. */
let colaAnalisisBiblioteca = Promise.resolve();
function analizarItemBiblioteca(item) {
  colaAnalisisBiblioteca = colaAnalisisBiblioteca.then(async () => {
    try {
      asegurarAudio();
      const copia = await item.archivo.arrayBuffer();
      const buffer = await decodificarAudio(copia);
      item.bpm = estimarBPM(buffer);
      item.intro = analizarIntroOutro(buffer);
      guardarItemBiblioteca(item);
      renderizarBiblioteca();
    } catch (_) { /* si no se puede analizar, la pista sigue en la lista sin BPM */ }
  }).catch(() => {});
}

/* Normaliza un BPM a la ventana 100–200 (equivalencia mitad/doble tiempo) */
function bpmNormalizado(bpm) {
  let b = bpm;
  while (b < 100) b *= 2;
  while (b >= 200) b /= 2;
  return b;
}

/* Emparejar por ritmo: reordena la lista encadenando BPM compatibles
   (como haría un DJ: 70 BPM encaja con 140 a doble tiempo).
   Espera a que termine el análisis de la biblioteca (o lo reintenta en
   las que quedaron sin BPM) y siempre muestra el resultado al usuario. */
async function emparejarPorRitmo() {
  const btn = $("btnEmparejar");
  const textoOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = "⏳ Analizando ritmo…";
  try {
    await colaAnalisisBiblioteca;
    const sinBpm = biblioteca.filter((p) => !p.bpm);
    if (sinBpm.length && biblioteca.length >= 2) {
      sinBpm.forEach((p) => analizarItemBiblioteca(p));
      await colaAnalisisBiblioteca;
    }
    const conBpm = biblioteca.filter((p) => p.bpm);
    if (conBpm.length < 2) {
      $("autoDJInfo").textContent = "Emparejar por ritmo: no se pudo detectar el BPM en al menos 2 canciones. " +
        "Prueba con otros MP3 o recarga la página e inténtalo de nuevo.";
      return;
    }
    const resto = [...conBpm];
    const ordenados = [resto.shift()];
    while (resto.length) {
      const referencia = bpmNormalizado(ordenados[ordenados.length - 1].bpm);
      let mejor = 0, mejorDistancia = Infinity;
      resto.forEach((p, i) => {
        const distancia = Math.abs(Math.log2(bpmNormalizado(p.bpm) / referencia));
        if (distancia < mejorDistancia) { mejorDistancia = distancia; mejor = i; }
      });
      ordenados.push(resto.splice(mejor, 1)[0]);
    }
    const sinBpm2 = biblioteca.filter((p) => !p.bpm);
    biblioteca.length = 0;
    biblioteca.push(...ordenados, ...sinBpm2);
    guardarOrdenBiblioteca();
    $("autoDJInfo").textContent =
      `Lista emparejada por ritmo: ${ordenados.map((p) => p.bpm).join(" → ")} BPM (mitad/doble tiempo incluidos).`;
  } finally {
    btn.textContent = textoOriginal;
    renderizarBiblioteca();
  }
}

function renderizarBiblioteca() {
  const lista = $("listaBiblioteca");
  lista.innerHTML = "";
  $("bibliotecaVacia").classList.toggle("oculto", biblioteca.length > 0);

  biblioteca.forEach((item, indice) => {
    const li = document.createElement("li");
    li.className = "cancion" + (autoDJ.activo && indice === autoDJ.indice ? " marcada" : "");
    li.draggable = true;
    li.title = "Arrastra para reordenar";
    li.innerHTML = `
      <div class="cancion-info">
        <span class="cancion-nombre">${indice + 1}. ${escapeHTML(item.nombre)}</span>
        <span class="cancion-duracion">${item.duracion ? formatearTiempo(item.duracion) : "…"}${item.bpm ? ` · ${item.bpm} BPM` : ""}</span>
      </div>
      <div class="cancion-acciones">
        <button class="mini mini-a" type="button">Enviar a A</button>
        <button class="mini mini-b" type="button">Enviar a B</button>
        <button class="mini" type="button" title="Subir">↑</button>
        <button class="mini" type="button" title="Bajar">↓</button>
        <button class="mini mini-borrar" type="button">Quitar</button>
      </div>`;
    const [btnA, btnB, btnSubir, btnBajar, btnQuitar] = li.querySelectorAll("button");
    btnA.addEventListener("click", () => cargarEnPlato(platoA, item.archivo));
    btnB.addEventListener("click", () => cargarEnPlato(platoB, item.archivo));
    btnSubir.addEventListener("click", () => moverEnBiblioteca(indice, indice - 1));
    btnBajar.addEventListener("click", () => moverEnBiblioteca(indice, indice + 1));
    btnQuitar.addEventListener("click", () => {
      const quitado = biblioteca[indice];
      biblioteca.splice(indice, 1);
      if (quitado) borrarItemBiblioteca(quitado.id);
      if (autoDJ.activo && indice <= autoDJ.indice) autoDJ.indice = Math.max(0, autoDJ.indice - 1);
      renderizarBiblioteca();
    });

    // Reordenar arrastrando (ordenar con el ratón)
    li.addEventListener("dragstart", (e) => { li.classList.add("arrastrando"); e.dataTransfer.setData("text/plain", item.id); });
    li.addEventListener("dragend", () => li.classList.remove("arrastrando"));
    li.addEventListener("dragover", (e) => e.preventDefault());
    li.addEventListener("drop", (e) => {
      e.preventDefault();
      const idArrastrado = Number(e.dataTransfer.getData("text/plain"));
      const desde = biblioteca.findIndex((x) => x.id === idArrastrado);
      if (desde < 0 || desde === indice) return;
      const [movido] = biblioteca.splice(desde, 1);
      biblioteca.splice(indice, 0, movido);
      guardarOrdenBiblioteca();
      renderizarBiblioteca();
    });
    lista.appendChild(li);
  });

  $("btnAutoDJ").disabled = biblioteca.length === 0 && !autoDJ.activo;
  // El botón Emparejar nunca se bloquea: al pulsarlo espera al análisis
  $("autoDJInfo").textContent = autoDJ.activo
    ? `Sonando canción ${autoDJ.indice + 1} de ${biblioteca.length}: ${biblioteca[autoDJ.indice]?.nombre || ""}`
    : biblioteca.length === 0
      ? "Añade al menos 1 canción para activarlo."
      : `Listo: se mezclarán ${biblioteca.length} canción(es) en orden.`;
}

function moverEnBiblioteca(desde, hasta) {
  if (hasta < 0 || hasta >= biblioteca.length) return;
  const [item] = biblioteca.splice(desde, 1);
  biblioteca.splice(hasta, 0, item);
  guardarOrdenBiblioteca();
  renderizarBiblioteca();
}
const escapeHTML = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- Persistencia de la biblioteca (IndexedDB) ----------
   Los MP3 se guardan como Blob en el navegador (sin servidor), así la
   lista —con su orden y duraciones— sobrevive al reiniciar el navegador
   y las canciones siguen pudiendo enviarse a los platos. */
let dbBiblioteca = null;
let promesaDB = null;

function asegurarDBBiblioteca() {
  if (!promesaDB) {
    promesaDB = new Promise((resolve) => {
      try {
        if (!window.indexedDB) { resolve(null); return; }
        const peticion = indexedDB.open("denonMixDJ", 1);
      peticion.onupgradeneeded = () => peticion.result.createObjectStore("biblioteca", { keyPath: "id" });
      peticion.onsuccess = () => { dbBiblioteca = peticion.result; resolve(dbBiblioteca); };
      peticion.onerror = () => resolve(null);
      } catch (_) { resolve(null); } // Safari privado, etc.: la app sigue en memoria
    });
  }
  return promesaDB;
}

async function guardarItemBiblioteca(item) {
  if (!item.archivo) return;
  const db = await asegurarDBBiblioteca();
  if (!db) return;
  try {
    db.transaction("biblioteca", "readwrite").objectStore("biblioteca").put({
      id: item.id, nombre: item.nombre, duracion: item.duracion,
      orden: biblioteca.indexOf(item), archivo: item.archivo,
      bpm: item.bpm || null, intro: item.intro || null,
    });
  } catch (_) { /* IndexedDB no disponible: la lista vive en memoria */ }
}

async function borrarItemBiblioteca(id) {
  const db = await asegurarDBBiblioteca();
  if (!db) return;
  try { db.transaction("biblioteca", "readwrite").objectStore("biblioteca").delete(id); } catch (_) {}
}

/* Tras reordenar (arrastre o ↑/↓) se guarda el nuevo orden de toda la lista */
function guardarOrdenBiblioteca() { biblioteca.forEach((item) => guardarItemBiblioteca(item)); }

/* Al arrancar: restaura la lista guardada (archivos incluidos) */
async function cargarBibliotecaGuardada() {
  const db = await asegurarDBBiblioteca();
  if (db) {
    const registros = await new Promise((resolve) => {
      try {
        const peticion = db.transaction("biblioteca", "readonly").objectStore("biblioteca").getAll();
        peticion.onsuccess = () => resolve(peticion.result || []);
        peticion.onerror = () => resolve([]);
      } catch (_) { resolve([]); }
    });
    registros.sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0)).forEach((reg) => {
      if (!reg.archivo || biblioteca.some((p) => p.id === reg.id)) return;
      const archivo = reg.archivo instanceof File ? reg.archivo
        : new File([reg.archivo], reg.nombre, { type: reg.archivo.type || "audio/mpeg" });
      const item = { id: reg.id, archivo, nombre: reg.nombre, duracion: reg.duracion || null, bpm: reg.bpm || null, intro: reg.intro || null };
      biblioteca.push(item);
      if (!item.bpm) analizarItemBiblioteca(item); // restaurada sin análisis: analizarla ahora
      idContador = Math.max(idContador, reg.id + 1);
    });
  }
  renderizarBiblioteca();
}

$("inputBiblioteca").addEventListener("change", (e) => {
  añadirABiblioteca(e.target.files);
  e.target.value = "";
});

$("btnEmparejar").addEventListener("click", emparejarPorRitmo);

/* ============================================================
   5) CROSSFADER Y AUTO-MEZCLA SUAVE
   x = 0 → solo A · x = 0.5 → ambos · x = 1 → solo B
   (curva de igual potencia: coseno/seno)
   ============================================================ */
let valorCrossfader = 0;
let tokenAutoMezcla = 0; // cancelar animaciones anteriores

function aplicarCrossfader(x) {
  valorCrossfader = clamp(x, 0, 1);
  if (!ctx) return;
  const t = ctx.currentTime;
  platoA.nodoCross.gain.setTargetAtTime(Math.cos(valorCrossfader * Math.PI / 2), t, 0.02);
  platoB.nodoCross.gain.setTargetAtTime(Math.cos((1 - valorCrossfader) * Math.PI / 2), t, 0.02);
  $("crossfader").value = Math.round(valorCrossfader * 100);
}

$("crossfader").addEventListener("input", (e) => {
  tokenAutoMezcla++; // el usuario toma el mando: se cancela la mezcla automática
  mezclaProgramada = null; // y también cualquier mezcla programada en el outro
  if (autoDJ.mezclando) autoDJ.mezclando = false; // el Auto-DJ volverá a intentarlo en breve
  aplicarCrossfader(Number(e.target.value) / 100);
});

/* Mueve el crossfader suavemente hasta el destino en `duracionSeg` segundos */
function animarCrossfader(hasta, duracionSeg, alTerminar) {
  asegurarAudio();
  const token = ++tokenAutoMezcla;
  const desde = valorCrossfader, inicio = performance.now();
  const paso = (ahora) => {
    if (token !== tokenAutoMezcla) return; // cancelada por el usuario
    const t = clamp((ahora - inicio) / (duracionSeg * 1000), 0, 1);
    const suavizado = t * t * (3 - 2 * t); // easing suave
    aplicarCrossfader(desde + (hasta - desde) * suavizado);
    if (t < 1) requestAnimationFrame(paso);
    else if (alTerminar) alTerminar();
  };
  requestAnimationFrame(paso);
}

function actualizarBotonAutoMezcla() {
  const ambos = platoA.buffer && platoB.buffer;
  $("btnAutoMezcla").disabled = !ambos;
  $("autoMezclaInfo").textContent = ambos
    ? "Pulsa el botón y el crossfader se moverá solo, de forma suave."
    : "Carga una canción en cada plato, reproduce ambas y pulsa este botón.";
}

/* Transición profesional entre platos (1-clic):
   1) Swap de bajos: salen los graves del plato que se va y entran los del que viene.
   2) Barrido de filtro pasa-bajos en ambos sentidos.
   3) Throw de echo + reverb en la cola del plato saliente.
   Al terminar se restauran EQ/filtros del usuario y se pausa el origen. */
/* Sincroniza el tempo del plato entrante con el BPM efectivo del saliente.
   Si una canción es el doble de rápida que la otra (140↔70), se emparejan
   a mitad/doble tiempo; solo se toca el tempo si el ajuste cabe en ±20 %. */
function sincronizarTempo(destino, origen) {
  if (!destino.bpm || !origen.bpm) return;
  const objetivo = origen.bpm * origen.tempo;
  let mejor = null;
  [objetivo, objetivo / 2, objetivo * 2].forEach((meta) => {
    const ratio = meta / destino.bpm;
    if (ratio >= 0.8 && ratio <= 1.2) {
      const puntos = Math.abs(Math.log2(meta / objetivo));
      if (!mejor || puntos < mejor.puntos) mejor = { ratio, puntos };
    }
  });
  if (!mejor) return; // demasiado lejos: se mezcla sin tocar el tempo
  const porcentaje = clamp(Math.round((mejor.ratio - 1) * 100), -20, 20);
  destino.els.tempo.value = porcentaje;
  aplicarTempo(destino);
  destino.els.fx.textContent = `SYNC ${porcentaje > 0 ? "+" : ""}${porcentaje}%`;
}

function transicionProfesional(destino, durSeg, alTerminar, inicioDestino = 0) {
  asegurarAudio();
  if (!destino.buffer) return;
  const origen = otroPlato(destino), t = ctx.currentTime, d = Math.max(1, durSeg);
  sincronizarTempo(destino, origen); // empareja el ritmo antes de entrar
  // La pista entrante empieza en su inicio musical (se salta silencio/intro floja)
  if (inicioDestino > 0) irA(destino, inicioDestino);
  if (!destino.reproduciendo) reproducir(destino);
  origen.els.fx.textContent = "FX: ECHO + FILTRO ↓";
  destino.els.fx.textContent = "FX: FILTRO ↑ + BASS IN";

  // Swap de bajos (primera/segunda mitad de la transición)
  rampaAudio(origen.nodoBajos.gain, origen.nodoBajos.gain.value, -12, t, d * 0.55);
  rampaAudio(origen.nodoAgudos.gain, origen.nodoAgudos.gain.value, -10, t, d * 0.6);
  const bajosDestino = Number(destino.els.bajos.value);
  destino.nodoBajos.gain.cancelScheduledValues(t);
  destino.nodoBajos.gain.setValueAtTime(-12, t);
  destino.nodoBajos.gain.setValueAtTime(-12, t + d * 0.45);
  destino.nodoBajos.gain.linearRampToValueAtTime(bajosDestino, t + d * 0.95);

  // Barridos de filtro: el que sale se apaga, el que entra se abre
  rampaAudio(origen.nodoFiltro.frequency, 18000, 600, t, d);
  destino.nodoFiltro.frequency.cancelScheduledValues(t);
  destino.nodoFiltro.frequency.setValueAtTime(600, t);
  destino.nodoFiltro.frequency.linearRampToValueAtTime(18000, t + d);

  // Throw de echo y reverb sobre el plato saliente
  rampaAudio(origen.envioEco.gain, 0, 0.85, t + d * 0.1, d * 0.65);
  rampaAudio(origen.envioReverb.gain, 0, 0.5, t + d * 0.1, d * 0.7);
  rampaAudio(destino.envioReverb.gain, 0, 0.15, t, d * 0.8);

  animarCrossfader(destino === platoB ? 1 : 0, d, () => {
    const fin = ctx.currentTime;
    // Restaurar EQ y filtros guardados en los deslizadores; apagar efectos
    [origen, destino].forEach((p) => {
      p.nodoBajos.gain.setTargetAtTime(Number(p.els.bajos.value), fin, 0.05);
      p.nodoMedios.gain.setTargetAtTime(Number(p.els.medios.value), fin, 0.05);
      p.nodoAgudos.gain.setTargetAtTime(Number(p.els.agudos.value), fin, 0.05);
      p.nodoFiltro.frequency.setTargetAtTime(18000, fin, 0.05);
      p.envioEco.gain.setTargetAtTime(0, fin, 0.3);
      p.envioReverb.gain.setTargetAtTime(0, fin, 0.3);
      p.els.fx.textContent = "";
    });
    if (origen.reproduciendo) pausar(origen);
    if (alTerminar) alTerminar();
  });
}

/* Mezcla programada en el outro: si pulsas a media canción, la mezcla
   ESPERA al fin musical de la pista saliente (como un DJ) y la entrante
   empieza en su inicio musical. Se cancela si paras el plato saliente
   o si mueves el crossfader a mano. */
let mezclaProgramada = null;

function programarOMezclar(destino, durSeg) {
  const origen = otroPlato(destino);
  const inicioDestino = destino.intro ? destino.intro.inicio : 0;
  const finMusical = origen.intro ? origen.intro.fin : origen.buffer.duration;
  const durEfectiva = Math.min(durSeg, Math.max(2, finMusical * 0.4));
  const cuando = finMusical - durEfectiva; // el crossfade termina en el fin musical
  if (origen.reproduciendo && posicion(origen) < cuando - 0.15) {
    mezclaProgramada = { destino, origen, duracion: durEfectiva, cuando, inicioDestino };
    $("autoMezclaInfo").textContent =
      `Mezcla programada como DJ: empezará a las ${formatearTiempo(cuando)} ` +
      `(outro) y la otra pista entrará en su intro (${formatearTiempo(inicioDestino)}).`;
    return;
  }
  transicionProfesional(destino, durEfectiva, null, inicioDestino);
}

function comprobarMezclaProgramada() {
  if (!mezclaProgramada) return;
  if (!mezclaProgramada.origen.reproduciendo) { mezclaProgramada = null; return; }
  if (posicion(mezclaProgramada.origen) >= mezclaProgramada.cuando) {
    const m = mezclaProgramada;
    mezclaProgramada = null;
    transicionProfesional(m.destino, m.duracion, null, m.inicioDestino);
    $("autoMezclaInfo").textContent = "Mezcla profesional en curso (desde el outro, sin cortes)…";
  }
}

/* Botón Auto-Mezcla Suave: pasa de un plato a otro en 5/10/15 s */
$("btnAutoMezcla").addEventListener("click", () => {
  asegurarAudio();
  const duracion = Number($("duracionMezcla").value);
  // ¿Hacia dónde mezclamos? Hacia el plato que no suena a tope / no suena aún.
  const destinoB = (platoA.reproduciendo && !platoB.reproduciendo) ||
    (platoA.reproduciendo && platoB.reproduciendo && valorCrossfader <= 0.5);
  const destino = destinoB ? platoB : platoA;
  // Como un DJ: si queda mucha canción, la mezcla espera al outro;
  // la pista entrante arranca en su inicio musical (sin silencio).
  programarOMezclar(destino, duracion);
});

/* ============================================================
   6a) AUTO-DJ — Mezcla Automática de Lista
   Reproduce la biblioteca en orden mezclando cada canción
   con la siguiente, sin intervención del usuario.
   ============================================================ */
const autoDJ = { activo: false, profesional: false, indice: 0, platoActual: platoA, mezclando: false, precargando: false };

/* Arranca la cadena automática de la biblioteca (normal o profesional) */
async function iniciarAutoDJ(profesional) {
  if (biblioteca.length === 0) return;
  asegurarAudio();
  autoDJ.activo = true;
  autoDJ.profesional = !!profesional;
  autoDJ.indice = 0;
  autoDJ.platoActual = platoA;
  autoDJ.mezclando = false;
  $("btnAutoDJ").textContent = "■ Detener Mezcla Automática";
  $("btnAutoDJ").classList.replace("btn-morado", "btn-rojo");

  aplicarCrossfader(0);
  const cargada = await cargarEnPlato(platoA, biblioteca[0].archivo);
  if (cargada) reproducir(platoA);
  precargarSiguiente();
  renderizarBiblioteca();
}

$("btnAutoDJ").addEventListener("click", () => {
  if (autoDJ.activo) detenerAutoDJ();
  else iniciarAutoDJ($("chkPro").checked);
});

/* MEZCLA PROFESIONAL 1-CLIC: mezcla toda la lista con efectos de una vez.
   Sin lista (>=2 pistas) hace una transición pro entre los dos platos. */
$("btnProClick").addEventListener("click", () => {
  asegurarAudio();
  if (biblioteca.length >= 2) {
    if (!autoDJ.activo) iniciarAutoDJ($("chkPro").checked);
    else $("proInfo").textContent = "La mezcla profesional ya está sonando. ¡Disfruta!";
    return;
  }
  if (platoA.buffer && platoB.buffer) {
    const destinoB = (platoA.reproduciendo && !platoB.reproduciendo) ||
      (platoA.reproduciendo && platoB.reproduciendo && valorCrossfader <= 0.5);
    programarOMezclar(destinoB ? platoB : platoA, Number($("duracionMezcla").value));
    $("proInfo").textContent = $("autoMezclaInfo").textContent;
  } else {
    $("proInfo").textContent = "Añade al menos 2 MP3 a la biblioteca, o carga una canción en cada plato, y pulsa de nuevo.";
  }
});

function detenerAutoDJ(mensaje) {
  autoDJ.activo = false;
  autoDJ.mezclando = false;
  tokenAutoMezcla++; // cancela cualquier animación en curso
  $("btnAutoDJ").textContent = "▶ Mezcla Automática de Lista";
  $("btnAutoDJ").classList.replace("btn-rojo", "btn-morado");
  if (mensaje) $("autoDJInfo").textContent = mensaje;
  renderizarBiblioteca();
}

/* Deja preparada (en pausa) la siguiente canción en el otro plato */
async function precargarSiguiente() {
  if (!autoDJ.activo || autoDJ.precargando) return;
  const siguiente = biblioteca[autoDJ.indice + 1];
  if (!siguiente) return;
  autoDJ.precargando = true;
  const destino = otroPlato(autoDJ.platoActual);
  if (!destino.reproduciendo) await cargarEnPlato(destino, siguiente.archivo);
  if (destino.intro) irA(destino, destino.intro.inicio); // lista en su inicio musical
  autoDJ.precargando = false;
}

/* Comprobación periódica del Auto-DJ (se llama desde el bucle principal) */
function comprobarAutoDJ() {
  if (!autoDJ.activo || autoDJ.mezclando) return;
  const actual = autoDJ.platoActual;
  const duracionTotal = actual.buffer ? actual.buffer.duration : 0;
  if (!duracionTotal) return;

  const duracionMezcla = Number($("duracionMezcla").value);
  const restante = duracionTotal - posicion(actual);
  // Como un DJ: la mezcla se dispara para TERMINAR en el fin musical (outro)
  // de la canción saliente —sin cortar la parte fuerte— y la entrante
  // arranca en su inicio musical. En canciones cortas se acorta el fundido.
  const finMusical = actual.intro ? actual.intro.fin : duracionTotal;
  const durEfectiva = Math.min(duracionMezcla, Math.max(2, duracionTotal * 0.4));
  const restanteMusical = finMusical - posicion(actual);
  const umbral = Math.min(durEfectiva + 1, Math.max(2, duracionTotal * 0.4));
  if (restanteMusical > durEfectiva && restante > umbral) return;

  const siguiente = biblioteca[autoDJ.indice + 1];
  if (!siguiente) { // era la última: al terminar, se detiene solo
    if (restante <= 0.05) detenerAutoDJ("Mezcla Automática terminada. ¡Buen trabajo! 🎉");
    return;
  }
  const destino = otroPlato(actual);
  if (!destino.buffer || destino.buffer.duration === 0) { precargarSiguiente(); return; }

  autoDJ.mezclando = true;
  const finalizarTransicion = () => {
    if (actual.reproduciendo) pausar(actual);
    autoDJ.indice++;
    autoDJ.platoActual = destino;
    autoDJ.mezclando = false;
    renderizarBiblioteca();
    precargarSiguiente();
  };
  const inicioDestino = destino.intro ? destino.intro.inicio : 0;
  if (autoDJ.profesional) {
    // Transición pro desde el intro de la entrante (ella pausa el origen)
    transicionProfesional(destino, durEfectiva, finalizarTransicion, inicioDestino);
  } else {
    sincronizarTempo(destino, actual); // empareja el ritmo con la saliente
    irA(destino, inicioDestino); // entra en su inicio musical, sin silencio
    reproducir(destino);
    animarCrossfader(destino === platoB ? 1 : 0, durEfectiva, finalizarTransicion);
  }
}

/* ============================================================
   6b) GRABACIÓN DE LA MEZCLA → MP3
   MediaRecorder no codifica MP3, así que capturamos el PCM de la
   salida master y lo codificamos a MP3 con lamejs (lame.min.js).
   Si lamejs no estuviera disponible, se usa MediaRecorder (WebM/MP4).
   ============================================================ */
let grabador = null, fragmentos = [], inicioGrabacion = null;
let grabandoMP3 = false, capturadorPCM = null, nodoSilencioso = null;
let muestrasPCM = null, estadoRemuestreo = null;

function mostrarDescargaMezcla(blob, extension) {
  const enlace = $("enlaceDescarga");
  enlace.href = URL.createObjectURL(blob);
  enlace.download = `mi-mezcla.${extension}`;
  enlace.classList.remove("oculto");
  $("btnGrabar").textContent = "● Grabar mezcla";
  $("grabacionInfo").textContent =
    `Grabación lista en MP3 (${formatearTiempo((Date.now() - inicioGrabacion) / 1000)}) — pulsa Descargar.`;
  $("grabacionInfo").classList.remove("grabando");
}

/* Re-muestrea un bloque de 48 kHz (u otra tasa) a 44100 para lamejs */
function remuestrearBloque(izq, der) {
  if (ctx.sampleRate === 44100) return [izq, der];
  const st = estadoRemuestreo;
  const paso = ctx.sampleRate / 44100;
  const aIzq = (i) => (i < 0 ? st.prevIzq : izq[Math.min(i, izq.length - 1)]);
  const aDer = (i) => (i < 0 ? st.prevDer : der[Math.min(i, der.length - 1)]);
  const salidaIzq = [], salidaDer = [];
  let pos = st.frac;
  while (pos < izq.length) {
    const i = Math.floor(pos), f = pos - i;
    salidaIzq.push(aIzq(i) * (1 - f) + aIzq(i + 1) * f);
    salidaDer.push(aDer(i) * (1 - f) + aDer(i + 1) * f);
    pos += paso;
  }
  st.frac = pos - izq.length;
  st.prevIzq = izq[izq.length - 1];
  st.prevDer = der[der.length - 1];
  return [Float32Array.from(salidaIzq), Float32Array.from(salidaDer)];
}

function iniciarCapturaMP3() {
  muestrasPCM = { izq: [], der: [] };
  estadoRemuestreo = { frac: 0, prevIzq: 0, prevDer: 0 };
  capturadorPCM = ctx.createScriptProcessor(4096, 2, 2);
  master.connect(capturadorPCM);
  nodoSilencioso = ctx.createGain();
  nodoSilencioso.gain.value = 0; // salida muda: solo sirve para "tirar" del audio
  capturadorPCM.connect(nodoSilencioso);
  nodoSilencioso.connect(ctx.destination);
  capturadorPCM.onaudioprocess = (e) => {
    const [izq, der] = remuestrearBloque(
      e.inputBuffer.getChannelData(0), e.inputBuffer.getChannelData(1));
    muestrasPCM.izq.push(Float32Array.from(izq));
    muestrasPCM.der.push(Float32Array.from(der));
  };
}

function codificarYDescargarMP3() {
  $("grabacionInfo").textContent = "Codificando MP3…";
  setTimeout(() => { // deja que la interfaz pinte antes del cálculo
    try {
      const encoder = new lamejs.Mp3Encoder(2, 44100, 192);
      const partes = [];
      const aInt16 = (floats) => {
        const salida = new Int16Array(floats.length);
        for (let i = 0; i < floats.length; i++) {
          const v = Math.max(-1, Math.min(1, floats[i]));
          salida[i] = v < 0 ? v * 0x8000 : v * 0x7FFF;
        }
        return salida;
      };
      for (let i = 0; i < muestrasPCM.izq.length; i++) {
        const datos = encoder.encodeBuffer(aInt16(muestrasPCM.izq[i]), aInt16(muestrasPCM.der[i]));
        if (datos.byteLength) partes.push(datos);
      }
      const resto = encoder.flush();
      if (resto.byteLength) partes.push(resto);
      mostrarDescargaMezcla(new Blob(partes, { type: "audio/mpeg" }), "mp3");
    } catch (e) {
      $("grabacionInfo").textContent = "No se pudo codificar el MP3 en este navegador.";
      $("btnGrabar").textContent = "● Grabar mezcla";
      $("grabacionInfo").classList.remove("grabando");
    }
    muestrasPCM = null;
  }, 60);
}

function detenerCapturaMP3() {
  if (capturadorPCM) {
    capturadorPCM.onaudioprocess = null;
    try { master.disconnect(capturadorPCM); } catch (_) {}
    try { capturadorPCM.disconnect(); nodoSilencioso.disconnect(); } catch (_) {}
    capturadorPCM = null;
  }
  grabandoMP3 = false;
  codificarYDescargarMP3();
}

$("btnGrabar").addEventListener("click", () => {
  if (grabandoMP3) { detenerCapturaMP3(); return; }
  if (grabador && grabador.state === "recording") { grabador.stop(); return; }
  asegurarAudio();
  $("enlaceDescarga").classList.add("oculto");
  inicioGrabacion = Date.now();

  if (window.lamejs && lamejs.Mp3Encoder) {
    iniciarCapturaMP3();
    grabandoMP3 = true;
  } else {
    const tipos = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]
      .filter((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!window.MediaRecorder || tipos.length === 0) {
      $("grabacionInfo").textContent = "Tu navegador no permite grabar audio.";
      return;
    }
    fragmentos = [];
    grabador = new MediaRecorder(destinoGrabacion.stream, { mimeType: tipos[0] });
    grabador.addEventListener("dataavailable", (e) => { if (e.data.size) fragmentos.push(e.data); });
    grabador.addEventListener("stop", () => {
      const ext = tipos[0].includes("mp4") ? "m4a" : tipos[0].includes("ogg") ? "ogg" : "webm";
      mostrarDescargaMezcla(new Blob(fragmentos, { type: tipos[0] }), ext);
    });
    grabador.start();
  }
  $("btnGrabar").textContent = "■ Detener grabación";
  $("grabacionInfo").textContent = "Grabando… 0:00";
  $("grabacionInfo").classList.add("grabando");
});

/* Onda general superior: ambos platos lado a lado, como en las consolas */
function dibujarOndaGlobal() {
  const lienzo = $("ondaGlobal");
  if (!lienzo) return;
  const g = lienzo.getContext("2d"), W = lienzo.width, H = lienzo.height, mitad = W / 2;
  g.fillStyle = "#04070a"; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(34,211,238,.55)"; g.fillRect(mitad - 1, 0, 2, H);
  [["A", 0, "#38bdf8"], ["B", mitad, "#fb923c"]].forEach(([clave, x0, color]) => {
    const p = platos[clave];
    g.strokeStyle = "#223047"; g.beginPath(); g.moveTo(x0, H / 2); g.lineTo(x0 + mitad, H / 2); g.stroke();
    if (!p.picos) return;
    const ancho = mitad / p.picos.length;
    const fraccion = p.buffer ? posicion(p) / p.buffer.duration : 0;
    p.picos.forEach((pico, i) => {
      const h = Math.max(2, pico * (H - 10));
      g.fillStyle = i / p.picos.length <= fraccion ? color : "#3d4c63";
      g.fillRect(x0 + i * ancho, (H - h) / 2, Math.max(1, ancho - 0.5), h);
    });
    g.fillStyle = "#ffffff"; g.fillRect(x0 + fraccion * mitad - 1, 0, 2, H);
  });
}

/* ---------- Bucle principal: refresca tiempos, ondas y Auto-DJ ---------- */
setInterval(() => {
  [platoA, platoB].forEach(actualizarInterfaz);
  dibujarOndaGlobal();
  comprobarMezclaProgramada();
  comprobarAutoDJ();
  if ((grabador && grabador.state === "recording") || grabandoMP3) {
    $("grabacionInfo").textContent = `Grabando… ${formatearTiempo((Date.now() - inicioGrabacion) / 1000)}`;
  }
}, 150);

/* ---------- PWA: registro del service worker (solo vía http/https) ---------- */
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* sin conexión avanzada: la app sigue igual */ });
  });
}

/* ---------- Arranque ---------- */
// Permitir crear el AudioContext con el primer gesto (política de navegadores)
document.addEventListener("pointerdown", () => asegurarAudio(), { once: true });
actualizarInterfaz(platoA);
actualizarInterfaz(platoB);
cargarBibliotecaGuardada(); // restaura la lista guardada (o dibuja la vacía)
