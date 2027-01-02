# Personas en los vídeos

Immich solo busca caras en el primer fotograma de cada vídeo. Esta herramienta, que se ejecuta en el Mac, mira un fotograma por segundo, compara las caras con las personas que ya tienen nombre en Immich y enseña una página para revisarlas. No escribe nada en Immich hasta que se pulsa «Guardar».

```bash
python3 personas_videos.py "DVD 09"             # analizar y revisar
python3 personas_videos.py "DVD 09" --deshacer  # quitar lo que se guardó
```

- Necesita Python 3.9, `ffmpeg` y el contenedor de reconocimiento de Immich en `http://localhost:3003`. Pide una clave API del administrador, que no se guarda.
- Los resultados quedan en `~/personas-en-videos`. Si se corta, al repetir la orden sigue donde iba. Un vídeo que cambia de duración se vuelve a analizar.
- Las caras se añaden con `POST /api/faces`, como las que se ponen a mano: Immich no las quita al repetir la detección, y cada una se puede deshacer en «Cambios».
- Para guardar hace falta el parche: deja que una clave API del administrador añada y quite caras en las carpetas compartidas, y nada más (`adminKey` en `delegation.ts`).
- «Persona nueva…» crea a quien no estaba en Immich (`POST /api/people`) al guardar. Antes enseña los nombres parecidos. Immich saca su foto de la primera imagen del vídeo; si ahí no sale, hay que elegirle otra.
- Los límites para juntar caras se eligieron con las 402 aprobadas del DVD 10 (`evaluar_grupos.py`).

Pruebas: `python3 -m unittest`
