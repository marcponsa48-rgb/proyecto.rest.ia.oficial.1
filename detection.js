// -----------------------------------------------------------------------------
// Detección real de presencia mediante TensorFlow.js + COCO-SSD.
// -----------------------------------------------------------------------------
// Por qué COCO-SSD (y no MediaPipe/ONNX/reconocimiento facial):
//   - Es un modelo de detección de OBJETOS pre-entrenado (incluye la clase
//     "person") que corre 100% en el navegador con TensorFlow.js: sin
//     backend, sin enviar vídeo a ningún servidor.
//   - La variante `lite_mobilenet_v2` está pensada para tiempo real y va
//     razonablemente fluida también en móviles (iPhone/Android) en un
//     navegador moderno, que es un requisito explícito del proyecto.
//   - Solo necesitamos saber SI hay una persona dentro de la zona de una
//     mesa, no quién es: COCO-SSD nunca identifica ni reconoce caras, solo
//     devuelve una caja "person" con una puntuación de confianza. No hay
//     ningún dato biométrico en ningún punto de este pipeline.
//   - Frente a montar un pipeline propio con ONNX Runtime Web (más control,
//     pero mucha más complejidad de despliegue y sin ganancia real para
//     "persona sí/no en una zona"), COCO-SSD vía TF.js es la opción con
//     mejor equilibrio precisión/rendimiento/compatibilidad/facilidad de
//     despliegue para esta primera versión.
//
// Este módulo expone:
//   - loadDetectionModel(): descarga y prepara el modelo (una vez).
//   - detectPersons(videoEl): 1 inferencia -> lista de personas detectadas.
//   - ZoneOccupancyFilter: histéresis temporal por mesa (persistencia,
//     tiempo mínimo de ocupación, tiempo mínimo sin detección) para que una
//     mesa no cambie de estado por un fallo puntual del modelo.
//
// Nada de lo que hay aquí guarda imágenes ni vídeo: cada fotograma se lee,
// se pasa por el modelo en memoria, y se descarta inmediatamente.

let model = null;
let loadingPromise = null;

export function isModelLoaded() {
  return model !== null;
}

export async function loadDetectionModel(onProgress) {
  if (model) return model;
  if (loadingPromise) return loadingPromise;

  if (!window.tf || !window.cocoSsd) {
    throw new Error("Las librerías de visión artificial (TensorFlow.js / COCO-SSD) no se han cargado. Revisa tu conexión a internet.");
  }

  loadingPromise = (async () => {
    if (onProgress) onProgress("Preparando el motor de detección (TensorFlow.js)...");
    // El backend WebGL usa la GPU del dispositivo; es el más rápido en
    // navegador y el que mejor funciona también en móviles.
    await window.tf.setBackend("webgl").catch(() => window.tf.setBackend("cpu"));
    await window.tf.ready();

    if (onProgress) onProgress("Descargando el modelo de detección de personas...");
    model = await window.cocoSsd.load({ base: "lite_mobilenet_v2" });
    if (onProgress) onProgress("Modelo listo.");
    return model;
  })();

  return loadingPromise;
}

// Ejecuta una inferencia sobre el fotograma actual del vídeo y devuelve solo
// las detecciones de la clase "person" con la confianza mínima indicada.
// bbox viene en píxeles, en el sistema de coordenadas nativo del vídeo
// (video.videoWidth / video.videoHeight).
export async function detectPersons(videoEl, minScore = 0.5) {
  if (!model || !videoEl || videoEl.readyState < 2) return [];
  const predictions = await model.detect(videoEl);
  return predictions
    .filter((p) => p.class === "person" && p.score >= minScore)
    .map((p) => ({
      x: p.bbox[0],
      y: p.bbox[1],
      w: p.bbox[2],
      h: p.bbox[3],
      score: p.score,
    }));
}

// Convierte una zona normalizada (0-1, relativa al fotograma) en un
// rectángulo en píxeles del vídeo.
export function zoneToPixels(zone, videoWidth, videoHeight) {
  return {
    x: zone.x * videoWidth,
    y: zone.y * videoHeight,
    w: zone.w * videoWidth,
    h: zone.h * videoHeight,
  };
}

// Ratio de solape entre una persona detectada y una zona, relativo al menor
// de los dos rectángulos (así detecta bien tanto zonas pequeñas dentro de
// una persona grande como personas parciales dentro de zonas grandes).
export function overlapRatio(rectA, rectB) {
  const x1 = Math.max(rectA.x, rectB.x);
  const y1 = Math.max(rectA.y, rectB.y);
  const x2 = Math.min(rectA.x + rectA.w, rectB.x + rectB.w);
  const y2 = Math.min(rectA.y + rectA.h, rectB.y + rectB.h);

  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = rectA.w * rectA.h;
  const areaB = rectB.w * rectB.h;
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? interArea / smaller : 0;
}

// -----------------------------------------------------------------------------
// Filtro temporal (histéresis) por mesa: evita que la mesa "parpadee" entre
// OCUPADA y LIBRE por un fallo puntual del modelo o un frame perdido.
// -----------------------------------------------------------------------------
export class ZoneOccupancyFilter {
  constructor({ occupiedConfirmSeconds = 2, freeConfirmSeconds = 10 } = {}) {
    this.occupiedConfirmMs = occupiedConfirmSeconds * 1000;
    this.freeConfirmMs = freeConfirmSeconds * 1000;
    this.firstPositiveAt = null;
    this.firstNegativeAt = null;
    this.confirmedOccupied = false;
  }

  updateSettings({ occupiedConfirmSeconds, freeConfirmSeconds }) {
    if (occupiedConfirmSeconds != null) this.occupiedConfirmMs = occupiedConfirmSeconds * 1000;
    if (freeConfirmSeconds != null) this.freeConfirmMs = freeConfirmSeconds * 1000;
  }

  // Alimenta una lectura instantánea (¿hay presencia ahora mismo, sí/no?) y
  // devuelve { changed, occupied } si el filtro confirma un cambio de estado
  // sostenido en el tiempo, o { changed: false } si todavía no hay suficiente
  // evidencia.
  feed(hasPresenceNow) {
    const now = Date.now();

    if (hasPresenceNow) {
      this.firstNegativeAt = null;
      if (!this.firstPositiveAt) this.firstPositiveAt = now;

      if (!this.confirmedOccupied && now - this.firstPositiveAt >= this.occupiedConfirmMs) {
        this.confirmedOccupied = true;
        return { changed: true, occupied: true };
      }
    } else {
      this.firstPositiveAt = null;
      if (!this.firstNegativeAt) this.firstNegativeAt = now;

      if (this.confirmedOccupied && now - this.firstNegativeAt >= this.freeConfirmMs) {
        this.confirmedOccupied = false;
        return { changed: true, occupied: false };
      }
    }

    return { changed: false, occupied: this.confirmedOccupied };
  }

  reset(occupied = false) {
    this.confirmedOccupied = occupied;
    this.firstPositiveAt = null;
    this.firstNegativeAt = null;
  }
}
