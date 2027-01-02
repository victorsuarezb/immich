#!/usr/bin/env python3
"""Busca en los vídeos de Immich a las personas que ya tienen nombre.

Mira un fotograma cada cierto tiempo, compara las caras con las fotos de Immich
y enseña una página para revisarlas. Solo guarda lo que se aprueba en esa página.
Necesita Python 3.9, ffmpeg y el contenedor de reconocimiento de Immich.
"""

import argparse
import getpass
import http.server
import json
import math
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from operator import mul
from pathlib import Path

HERE = Path(__file__).resolve().parent
VERSION = 3

# Medidas con el DVD 10 y 258 caras revisadas (medir.py y evaluar.py)
LINK = 0.6  # como mucho, de media, para que dos grupos de caras del mismo vídeo sean la misma persona
FOLLOW = 0.75  # como mucho, para seguir a alguien que está en el mismo sitio un fotograma después
SURE = 0.48  # por debajo, y con ventaja, se propone ya marcada
DOUBTFUL = 0.6  # por debajo, se propone sin marcar
MARGIN = 0.1  # ventaja sobre la segunda persona más parecida
UNKNOWN_LINK = 0.65  # para juntar a un desconocido de varios vídeos. A partir de 0,7 se mezclan personas (evaluar_grupos.py)
NEAR_PRESENT = 0.05  # si quien ya está en el vídeo se parece casi tanto como la primera, lo más probable es que sea él
REPEATED = 0.3  # una cara así de parecida a otra ya guardada en el mismo vídeo es la misma
MIN_HEIGHT = 60  # píxeles. Las desconocidas más pequeñas, o vistas menos veces, quedan plegadas
MIN_SEEN = 3


# ---------- Caras ----------


def unit(vector):
    norm = math.sqrt(sum(map(mul, vector, vector))) or 1.0
    return [value / norm for value in vector]


# Desde Python 3.12 hay una función propia que tarda la mitad
dot = getattr(math, "sumprod", lambda a, b: sum(map(mul, a, b)))


def distance(a, b):
    return 1.0 - dot(a, b)


def center(faces):
    total = [0.0] * len(faces[0]["embedding"])
    for face in faces:
        weight = face["quality"]
        total = [t + weight * v for t, v in zip(total, face["embedding"])]
    return unit(total)


def iou(a, b):
    """Las cajas son (x1, y1, x2, y2) de 0 a 1"""
    width = min(a[2], b[2]) - max(a[0], b[0])
    height = min(a[3], b[3]) - max(a[1], b[1])
    if width <= 0 or height <= 0:
        return 0.0
    shared = width * height
    area = lambda box: (box[2] - box[0]) * (box[3] - box[1])
    return shared / (area(a) + area(b) - shared)


def cluster(faces):
    """Junta las caras de un vídeo por persona. Dos caras del mismo fotograma nunca son la misma"""
    tracks, open_tracks = [], []
    by_frame = {}
    for face in faces:
        by_frame.setdefault(face["frame"], []).append(face)
    for frame in sorted(by_frame):
        # Primero se sigue a cada uno mientras no se mueve de sitio
        pairs = []
        for track in open_tracks:
            last = track[-1]
            if last["frame"] != frame - 1:
                continue
            for face in by_frame[frame]:
                gap = distance(last["embedding"], face["embedding"])
                if gap <= FOLLOW and iou(last["box"], face["box"]) > 0.4:
                    pairs.append((gap, id(track), id(face), track, face))
        taken, following = set(), []
        for _, track_id, face_id, track, face in sorted(pairs, key=lambda pair: pair[0]):
            if track_id not in taken and face_id not in taken:
                taken |= {track_id, face_id}
                track.append(face)
                following.append(track)
        started = [[face] for face in by_frame[frame] if id(face) not in taken]
        tracks += started
        open_tracks = following + started

    centers = [center(track) for track in tracks]
    frames = [{face["frame"] for face in track} for track in tracks]
    groups = link(centers, LINK, lambda i, j: bool(frames[i] & frames[j]))
    result = []
    for group in groups:
        members = [face for i in group for face in tracks[i]]
        # Immich solo guarda la imagen del principio: si ya sale ahí, el recuadro se pone en su sitio
        first = next((face["box"] for face in members if face["frame"] == 0), None)
        result.append({"faces": members, "first": first, "frames": {face["frame"] for face in members}, "center": center(members)})
    return result


def link(vectors, limit, apart=lambda i, j: False):
    """Junta por parejas los grupos más parecidos de media, hasta el límite. Devuelve listas de posiciones.

    La media de todas las parejas evita las cadenas, que acaban juntando a dos hermanos parecidos"""
    groups = {i: [i] for i in range(len(vectors))}
    sums = dict(enumerate(vectors))
    split = {(i, j) for i in groups for j in range(i + 1, len(vectors)) if apart(i, j)}
    gaps = {
        i: {j: distance(vectors[i], vectors[j]) for j in range(i + 1, len(vectors)) if (i, j) not in split}
        for i in groups
    }
    nearest = {i: min(row.items(), key=lambda pair: pair[1], default=None) for i, row in gaps.items()}
    while True:
        i = min((i for i, best in nearest.items() if best), key=lambda i: nearest[i][1], default=None)
        if i is None or nearest[i][1] > limit:
            return list(groups.values())
        j = nearest[i][0]
        groups[i] += groups.pop(j)
        sums[i] = [a + b for a, b in zip(sums[i], sums.pop(j))]
        gaps.pop(j)
        gaps[i].pop(j, None)
        nearest.pop(j)
        for k in groups:
            if k == i:
                continue
            pair, other = (min(i, k), max(i, k)), (min(j, k), max(j, k))
            if pair in split or other in split:
                split.add(pair)
                gaps[pair[0]].pop(pair[1], None)
            else:
                gaps[pair[0]][pair[1]] = 1.0 - dot(sums[i], sums[k]) / (len(groups[i]) * len(groups[k]))
            gaps[k].pop(j, None)
            if k < i or (nearest[k] and nearest[k][0] == j):
                nearest[k] = min(gaps[k].items(), key=lambda pair: pair[1], default=None)
        nearest[i] = min(gaps[i].items(), key=lambda pair: pair[1], default=None)


def match(vector, references):
    """La persona más parecida: la media de sus dos fotos más cercanas, y la ventaja sobre la siguiente"""
    ranking = []
    for person, vectors in references.items():
        nearest = sorted(distance(vector, other) for other in vectors)[:2]
        if nearest:
            ranking.append((sum(nearest) / len(nearest), person))
    ranking.sort()
    if not ranking:
        return None
    gap = ranking[1][0] - ranking[0][0] if len(ranking) > 1 else 1.0
    return {"person": ranking[0][1], "distance": ranking[0][0], "margin": gap, "ranking": ranking}


def may_be_present(found, present, near=NEAR_PRESENT):
    """Una propuesta que no es clara, cuando alguien que ya está en el vídeo se le parece casi igual"""
    if not found or (found["distance"] <= SURE and found["margin"] >= MARGIN):
        return False
    limit = min(DOUBTFUL, found["distance"] + near)
    return any(person in present and gap <= limit for gap, person in found["ranking"])


def height(item):
    return (item["box"][3] - item["box"][1]) * item["size"][1]


def level(found, item):
    if found and found["distance"] <= SURE and found["margin"] >= MARGIN:
        if item["seen"] >= 2 or height(item) >= 80:
            return "sure"
    # Cuanto menos se parece, más ventaja tiene que llevar
    if found:
        needed = 0 if found["distance"] <= SURE else MARGIN / 2 if found["distance"] <= 0.55 else MARGIN
        if found["distance"] <= DOUBTFUL and found["margin"] >= needed:
            return "doubtful"
    return "unknown" if height(item) >= MIN_HEIGHT and item["seen"] >= MIN_SEEN else "poor"


def group_unknown(items):
    """Junta las apariciones sin nombre de todos los vídeos"""
    if len(items) > 1500:
        return [[item] for item in items]
    # Un vídeo que no se pudo repetir conserva el resultado antiguo, sin la lista de fotogramas
    frames = [set(item.get("frames", [])) for item in items]
    groups = link(
        [item["center"] for item in items],
        UNKNOWN_LINK,
        lambda i, j: items[i]["video"] == items[j]["video"] and bool(frames[i] & frames[j]),
    )
    groups = [[items[i] for i in group] for group in groups]
    return sorted(groups, key=lambda g: (-len({i["video"] for i in g}), -sum(i["seen"] for i in g)))


def by_video(items):
    """Una persona, una tarjeta por vídeo: la mejor aparición y las claves de todas"""
    videos = {}
    for item in items:
        videos.setdefault(item["video"], []).append(item)
    return [
        {**max(group, key=lambda i: (i["level"] == "sure", height(i))), "all": group} for group in videos.values()
    ]


def normalize(name):
    text = unicodedata.normalize("NFD", name)
    return " ".join("".join(c for c in text if unicodedata.category(c) != "Mn").lower().split())


def spread(items, count):
    """Elige unas cuantas repartidas por toda la lista, para tener a cada persona en todas sus edades"""
    if len(items) <= count:
        return items
    if count == 1:
        return [items[len(items) // 2]]
    return [items[round(i * (len(items) - 1) / (count - 1))] for i in range(count)]


# ---------- Immich y el reconocimiento de caras ----------


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def send(request, timeout=300, tries=3):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", "replace")
            if error.code < 500 or attempt == tries - 1:
                try:
                    body = json.loads(body).get("message", body)
                except (ValueError, AttributeError):
                    pass
                raise ApiError(error.code, str(body)[:300])
        except (urllib.error.URLError, OSError) as error:
            if attempt == tries - 1:
                raise ApiError(0, f"No responde {request.host}: {error}")
        time.sleep(2 * (attempt + 1))


class Immich:
    def __init__(self, url, key):
        self.url = url.rstrip("/")
        self.public_url = self.url
        self.key = key

    def request(self, method, path, body=None, owner=None):
        headers = {"x-api-key": self.key, "Accept": "*/*"}
        if owner:
            headers["x-folder-permissions-owner"] = owner
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        return urllib.request.Request(self.url + "/api" + path, data=data, headers=headers, method=method)

    def json(self, method, path, body=None, owner=None):
        # Lo que cambia algo se envía una sola vez
        tries = 3 if method == "GET" or path.startswith("/search") else 1
        answer = send(self.request(method, path, body, owner), tries=tries)
        return json.loads(answer) if answer else None

    def bytes(self, path):
        return send(self.request("GET", path))

    def download(self, path, target):
        with urllib.request.urlopen(self.request("GET", path), timeout=300) as response, open(target, "wb") as file:
            shutil.copyfileobj(response, file, 1 << 20)

    def search(self, **filters):
        page = 1
        while page:
            found = self.json("POST", "/search/metadata", {**filters, "page": int(page), "size": 1000})["assets"]
            yield from found["items"]
            page = found.get("nextPage")

    def people(self):
        page = 1
        while True:
            found = self.json("GET", f"/people?withHidden=true&size=1000&page={page}")
            yield from found["people"]
            if not found.get("hasNextPage"):
                return
            page += 1

    def faces(self, asset):
        return self.json("GET", f"/faces?id={asset}")


class Recognizer:
    def __init__(self, url, model, min_score):
        self.url = url.rstrip("/")
        self.entries = json.dumps(
            {
                "facial-recognition": {
                    "detection": {"modelName": model, "options": {"minScore": min_score}},
                    "recognition": {"modelName": model},
                }
            }
        )

    def ping(self):
        send(urllib.request.Request(self.url + "/ping"), timeout=5, tries=1)

    def detect(self, image):
        mark = secrets.token_hex(16)
        body = (
            f'--{mark}\r\nContent-Disposition: form-data; name="entries"\r\n\r\n{self.entries}\r\n'
            f'--{mark}\r\nContent-Disposition: form-data; name="image"; filename="image"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        body += image + f"\r\n--{mark}--\r\n".encode()
        headers = {"Content-Type": f"multipart/form-data; boundary={mark}"}
        answer = json.loads(send(urllib.request.Request(self.url + "/predict", data=body, headers=headers)))
        width, height = answer["imageWidth"], answer["imageHeight"]
        faces = []
        for face in answer["facial-recognition"]:
            box = face["boundingBox"]
            vector = face["embedding"]
            vector = json.loads(vector) if isinstance(vector, str) else vector
            corners = [box["x1"] / width, box["y1"] / height, box["x2"] / width, box["y2"] / height]
            size = (box["x2"] - box["x1"]) * (box["y2"] - box["y1"])
            faces.append(
                {
                    "box": [min(1.0, max(0.0, value)) for value in corners],
                    "embedding": unit(vector),
                    "quality": face["score"] * math.sqrt(max(size, 1)),
                    "size": [width, height],
                }
            )
        return faces


# ---------- Trabajo ----------


def write_json(path, data):
    draft = path.with_name(path.name + ".tmp")
    draft.write_text(json.dumps(data), encoding="utf-8")
    os.replace(draft, path)


def read_json(path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def shorten(vector):
    return [round(value, 5) for value in vector]


class Store:
    def __init__(self, folder):
        self.folder = folder
        self.videos = folder / "videos"
        self.frames = folder / "fotogramas"
        for path in (folder, self.videos, self.frames):
            path.mkdir(parents=True, exist_ok=True)
        self.saved = read_json(folder / "guardadas.json", [])
        self.dismissed = set(read_json(folder / "descartadas.json", []))
        self.dismissed_faces = read_json(folder / "descartadas-caras.json", [])

    def add_saved(self, entry):
        self.saved.append(entry)
        write_json(self.folder / "guardadas.json", self.saved)

    def remove_saved(self, entry):
        self.saved.remove(entry)
        write_json(self.folder / "guardadas.json", self.saved)

    def dismiss(self, keys):
        self.dismissed |= set(keys)
        write_json(self.folder / "descartadas.json", sorted(self.dismissed))

    def forget_result(self, video):
        """Antes de repetir un análisis, recuerda las caras descartadas, porque sus claves van a cambiar"""
        old = read_json(self.videos / f"{video}.json", {})
        known = {face["key"] for face in self.dismissed_faces}
        faces = [
            {"key": item["key"], "video": video, "center": item["center"]}
            for item in old.get("appearances", [])
            if item["key"] in self.dismissed and item["key"] not in known
        ]
        if faces:
            self.dismissed_faces += faces
            write_json(self.folder / "descartadas-caras.json", self.dismissed_faces)

    def results(self):
        for path in sorted(self.videos.glob("*.json")):
            yield read_json(path, None)


def progress(text):
    print("\r\033[K" + text, end="", flush=True)


def load_people(immich):
    """Una entrada por nombre, aunque Immich tenga a alguien repartido en varias personas"""
    people = {}
    for person in immich.people():
        if person.get("name") and person["name"].strip():
            entry = people.setdefault(normalize(person["name"]), {"name": person["name"].strip(), "ids": []})
            entry["ids"].append(person["id"])
    return people


def load_references(immich, recognizer, store, people, count, model):
    cache_path = store.folder / f"caras-conocidas-{model.replace('/', '_')}.json"
    cache = read_json(cache_path, {})
    by_id = {person_id: key for key, person in people.items() for person_id in person["ids"]}
    wanted = set()
    for index, (key, person) in enumerate(people.items(), 1):
        progress(f"Buscando fotos de cada persona: {index} de {len(people)}")
        photos = {}
        for person_id in person["ids"]:
            for asset in immich.search(personIds=[person_id], type="IMAGE"):
                photos[asset["id"]] = asset.get("localDateTime") or ""
        wanted |= set(spread(sorted(photos, key=lambda i: (photos[i], i)), count))

    def learn(asset):
        """Las caras se guardan de una vez para otra; los nombres se preguntan siempre, porque se corrigen en Immich"""
        faces = cache.get(asset)
        try:
            named = [face for face in immich.faces(asset) if (face.get("person") or {}).get("id") in by_id]
            if not faces or "box" not in faces[0]:
                found = recognizer.detect(immich.bytes(f"/assets/{asset}/thumbnail?size=preview"))
                faces = [{"box": face["box"], "embedding": shorten(face["embedding"])} for face in found]
        except ApiError as error:
            if error.status in (0, 401, 403):
                raise
            return asset, []
        faces = [{**face, "person": None} for face in faces]
        for face in named:
            width, height = face["imageWidth"] or 1, face["imageHeight"] or 1
            box = [
                face["boundingBoxX1"] / width,
                face["boundingBoxY1"] / height,
                face["boundingBoxX2"] / width,
                face["boundingBoxY2"] / height,
            ]
            best = max(faces, key=lambda f: iou(box, f["box"]), default=None)
            if best and iou(box, best["box"]) > 0.4:
                best["person"] = face["person"]["id"]
        return asset, faces

    with ThreadPoolExecutor(4) as pool:
        for index, (asset, faces) in enumerate(pool.map(learn, sorted(wanted)), 1):
            cache[asset] = faces
            progress(f"Aprendiendo las caras de tus fotos: {index} de {len(wanted)}")
            if index % 200 == 0:
                write_json(cache_path, cache)
    write_json(cache_path, cache)
    print()

    references = {}
    for asset in wanted:
        for face in cache[asset]:
            if face["person"] in by_id:
                references.setdefault(by_id[face["person"]], []).append(unit(face["embedding"]))
    for entry in store.saved:
        if entry["person"] in people:
            references.setdefault(entry["person"], []).append(unit(entry["center"]))
    return references


def extract(video, folder, fps):
    command = ["ffmpeg", "-nostdin", "-v", "error", "-i", str(video), "-an", "-vf", f"fps={fps}", "-q:v", "2"]
    done = subprocess.run([*command, str(folder / "%06d.jpg")], capture_output=True, text=True)
    frames = sorted(folder.glob("*.jpg"))
    if not frames:
        raise RuntimeError(done.stderr.strip()[-200:] or "no tiene imagen")
    return frames


def scan_video(immich, recognizer, store, asset, settings, pool):
    fps = settings["fps"]
    with tempfile.TemporaryDirectory(prefix="personas-") as temp:
        folder = Path(temp)
        video = folder / ("video" + Path(asset["originalFileName"]).suffix)
        immich.download(f"/assets/{asset['id']}/original", video)
        frames = extract(video, folder, fps)
        faces = []
        for number, found in enumerate(pool.map(lambda f: recognizer.detect(f.read_bytes()), frames)):
            faces += [{**face, "frame": number} for face in found]
        appearances = []
        for number, group in enumerate(cluster(faces)):
            best = max(group["faces"], key=lambda f: f["quality"])
            picture = f"{asset['id']}-v{VERSION}-{number}.jpg"
            shutil.copyfile(frames[best["frame"]], store.frames / picture)
            appearances.append(
                {
                    "key": f"{asset['id']}-v{VERSION}-{number}",
                    "picture": picture,
                    "box": best["box"],
                    "first": group["first"],
                    "size": best["size"],
                    "second": best["frame"] / fps,
                    "seen": len(group["faces"]),
                    "frames": sorted(group["frames"]),
                    "center": shorten(group["center"]),
                }
            )
    store.forget_result(asset["id"])
    write_json(
        store.videos / f"{asset['id']}.json",
        {
            "id": asset["id"],
            "name": asset["originalFileName"],
            "path": asset["originalPath"],
            "owner": asset["ownerId"],
            "duration": asset["duration"],
            "settings": settings,
            "frames": len(frames),
            "appearances": appearances,
        },
    )
    return len(frames), len(appearances)


def scan(immich, recognizer, store, assets, settings):
    pending = []
    for asset in assets:
        done = read_json(store.videos / f"{asset['id']}.json", {})
        # El checksum de Immich en estas carpetas es el de la ruta. La duración cambia al recortar o unir un
        # vídeo, pero no al moverlo ni al escribir sus datos
        if done.get("duration") != asset["duration"] or done.get("settings") != settings:
            pending.append(asset)
    print(f"{len(assets)} vídeos; {len(assets) - len(pending)} ya estaban analizados.")
    failed, frames, started = [], 0, time.time()
    with ThreadPoolExecutor(4) as pool:
        for index, asset in enumerate(pending, 1):
            try:
                frames += scan_video(immich, recognizer, store, asset, settings, pool)[0]
            except (RuntimeError, ApiError, OSError) as error:
                if isinstance(error, ApiError) and error.status in (0, 401, 403):
                    raise
                failed.append(f"{asset['originalFileName']}: {error}")
            left = (time.time() - started) / index * (len(pending) - index) / 60
            progress(f"Analizando vídeos: {index} de {len(pending)} (quedan unos {math.ceil(left)} min)")
    if pending:
        print(f"\n{frames} fotogramas en {(time.time() - started) / 60:.1f} minutos.")
    for line in failed:
        print("No se ha podido analizar", line)


# ---------- Revisión ----------


class Review:
    def __init__(self, immich, store, people, references, videos, everything=False):
        self.immich = immich
        self.store = store
        self.people = people
        self.references = references
        self.lock = threading.Lock()
        self.items = {}
        saved = {}
        for entry in store.saved + store.dismissed_faces:
            saved.setdefault(entry["video"], []).append(entry)
        results = [result for result in store.results() if result["id"] in videos]
        for index, result in enumerate(results, 1):
            if not everything:
                progress(f"Preparando la revisión: vídeo {index} de {len(results)}")
            present = set() if everything else self.present(result["id"])
            for item in result["appearances"]:
                item = {**item, "video": result["id"], "name": result["name"], "owner": result["owner"]}
                if everything:
                    self.items[item["key"]] = item
                    continue
                if any(
                    entry["key"] != item["key"] and distance(entry["center"], item["center"]) <= REPEATED
                    for entry in saved.get(result["id"], [])
                ):
                    continue
                found = match(item["center"], references)
                item["level"] = level(found, item)
                item["present"] = present
                item["match"] = found and {key: found[key] for key in ("person", "distance", "margin")}
                # Quien ya está en el vídeo no hace falta proponerlo
                if item["level"] in ("sure", "doubtful") and found["person"] in present:
                    continue
                # Se pliega en vez de quitarse, porque podría ser un hermano que también sale
                if item["level"] == "doubtful" and may_be_present(found, present):
                    item["level"] = "poor"
                self.items[item["key"]] = item

    def present(self, video):
        faces = self.immich.faces(video)
        return {normalize(face["person"].get("name") or "") for face in faces if face.get("person")} - {""}

    def pending(self):
        done = {entry["key"] for entry in self.store.saved} | self.store.dismissed
        return [item for key, item in self.items.items() if key not in done]

    def data(self):
        def card(item):
            fields = ("key", "video", "name", "box", "size", "second", "level")
            group = item.get("all", [item])
            return {
                **{field: item[field] for field in fields},
                "keys": [i["key"] for i in group],
                "seen": sum(i["seen"] for i in group),
            }

        known, unknown, poor = {}, [], []
        for item in self.pending():
            if item["level"] == "unknown":
                unknown.append(item)
            elif item["level"] == "poor":
                poor.append(item)
            else:
                known.setdefault(item["match"]["person"], []).append(item)
        strangers = []
        for items in group_unknown(unknown):
            # Muchas caras juntas se reconocen mejor que cada una por su lado
            whole = center([{"embedding": item["center"], "quality": item["seen"]} for item in items])
            found = match(whole, self.references)
            if len(items) > 1 and level(found, items[0]) in ("sure", "doubtful"):
                for item in items:
                    if found["person"] in item["present"]:
                        continue
                    known.setdefault(found["person"], []).append({**item, "level": "doubtful", "match": found})
            else:
                strangers.append({"person": None, "title": "", "cards": [card(i) for i in by_video(items)]})
        groups = []
        for person, items in known.items():
            cards = sorted(by_video(items), key=lambda i: (i["level"] != "sure", i["match"]["distance"]))
            groups.append({"person": person, "title": self.people[person]["name"], "cards": [card(i) for i in cards]})
        groups.sort(key=lambda group: -len(group["cards"]))
        people = [{"key": key, "name": person["name"]} for key, person in self.people.items()]
        return {
            "immich": self.immich.public_url,
            "known": groups,
            "unknown": strangers,
            "poor": [card(item) for item in sorted(poor, key=lambda i: (-height(i), i["key"]))],
            "people": sorted(people, key=lambda p: normalize(p["name"])),
        }

    def save(self, choices):
        """Cada elección es {key, person} o {keys, person}. Devuelve cuántas se han guardado y los fallos"""
        saved, errors = set(), []
        choices = [
            {"key": key, "person": choice.get("person"), "name": choice.get("name"), "choice": index}
            for index, choice in enumerate(choices)
            for key in choice.get("keys") or [choice.get("key")]
        ]
        # Una persona nueva toma su foto de la primera cara, y conviene que esté en la imagen del principio
        choices.sort(key=lambda c: not self.items.get(c["key"], {}).get("first"))
        with self.lock:
            done = {entry["key"] for entry in self.store.saved}
            for choice in choices:
                item, person = self.items.get(choice.get("key")), choice.get("person")
                if not item or item["key"] in done:
                    continue
                try:
                    if person not in self.people and not self.add_person(person, choice["name"]):
                        continue
                    self.save_one(item, person)
                    done.add(item["key"])
                    saved.add(choice["choice"])
                except ApiError as error:
                    if error.status == 403 and "signed in" in str(error):
                        errors.append("Falta instalar en el NAS el bloque que permite guardar caras en los vídeos.")
                        break
                    errors.append(f"{item['name']}: {error}")
        return {"saved": len(saved), "errors": errors}

    def add_person(self, key, name):
        """Crea a alguien que no estaba en Immich, a nombre de quien usa la herramienta, como los demás"""
        name = " ".join((name or "").split())
        if not name or normalize(name) != key:
            return False
        # Pueden haberla creado en Immich mientras se revisaba
        self.people.update(load_people(self.immich))
        if key not in self.people:
            person = self.immich.json("POST", "/people", {"name": name})
            self.people[key] = {"name": name, "ids": [person["id"]]}
        return True

    def save_one(self, item, person):
        before = self.immich.faces(item["video"])
        names = {normalize((face.get("person") or {}).get("name") or "") for face in before}
        face_id = None
        if person not in names:
            width, height = item["size"]
            x1, y1, x2, y2 = item.get("first") or item["box"]
            body = {
                "assetId": item["video"],
                "personId": self.people[person]["ids"][0],
                "imageWidth": width,
                "imageHeight": height,
                "x": round(x1 * width),
                "y": round(y1 * height),
                "width": max(1, round((x2 - x1) * width)),
                "height": max(1, round((y2 - y1) * height)),
            }
            self.immich.json("POST", "/faces", body, owner=self.owner(item))
            known = {face["id"] for face in before}
            new = [
                face["id"]
                for face in self.immich.faces(item["video"])
                if face["id"] not in known and normalize((face.get("person") or {}).get("name") or "") == person
            ]
            face_id = new[0] if len(new) == 1 else None
        self.store.add_saved(
            {
                "key": item["key"],
                "person": person,
                "video": item["video"],
                "name": item["name"],
                "owner": item["owner"],
                "face": face_id,
                # Para medir después qué tal acierta
                "proposed": item.get("match"),
                "present": sorted(names - {""}),
                "center": item["center"],
                "at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
        )

    def owner(self, item):
        return None if item["owner"] == self.immich.user else item["owner"]


def serve(review, port, open_browser=True):
    token = secrets.token_urlsafe(24)
    page = (HERE / "revision.html").read_text(encoding="utf-8").replace("__TOKEN__", token)

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def answer(self, status, body, kind):
            body = body if isinstance(body, bytes) else body.encode()
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def allowed(self):
            # Otra web abierta en el navegador no puede leer ni guardar nada
            return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

        def do_GET(self):
            path = urllib.parse.urlparse(self.path).path
            if not self.allowed():
                return self.answer(403, "", "text/plain")
            if path == "/":
                return self.answer(200, page, "text/html; charset=utf-8")
            if path == "/data" and self.headers.get("X-Token") == token:
                return self.answer(200, json.dumps(review.data()), "application/json")
            item = review.items.get(Path(path).stem) if path.startswith("/frame/") else None
            if item:
                return self.answer(200, (review.store.frames / item["picture"]).read_bytes(), "image/jpeg")
            return self.answer(404, "", "text/plain")

        def do_POST(self):
            if not self.allowed() or self.headers.get("X-Token") != token:
                return self.answer(403, "", "text/plain")
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                if self.path == "/save":
                    result = review.save(body["choices"])
                elif self.path == "/dismiss":
                    review.store.dismiss(key for key in body["keys"] if key in review.items)
                    result = {}
                else:
                    return self.answer(404, "", "text/plain")
            except (ValueError, KeyError, TypeError):
                return self.answer(400, "", "text/plain")
            return self.answer(200, json.dumps(result), "application/json")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"\nPágina de revisión: {url}\nDéjala abierta mientras revisas. Para terminar, pulsa Control + C aquí.")
    if open_browser:
        webbrowser.open(url)
    return server


def save_marks(review, path):
    """Guarda las marcas de un archivo. Se puede repetir: lo que ya está guardado no se duplica"""
    if not path.exists():
        sys.exit(f"No encuentro {path}.")
    marks = json.loads(path.read_text(encoding="utf-8"))
    unknown = sum(mark["key"] not in review.items or mark["person"] not in review.people for mark in marks)
    errors = []
    for index in range(0, len(marks), 10):
        errors += review.save(marks[index : index + 10])["errors"]
        progress(f"Guardando: {min(index + 10, len(marks))} de {len(marks)}")
        if errors:
            break
    done = {entry["key"]: entry for entry in review.store.saved}
    ours = [done[mark["key"]] for mark in marks if mark["key"] in done]
    print(f"\nMarcas en Immich: {len(ours)} de {len(marks)}.")
    print(f"Caras añadidas: {sum(bool(e['face']) for e in ours)}. En las demás, la persona ya estaba en el vídeo.")
    if unknown:
        print(f"No encuentro el vídeo o la persona de {unknown} marcas.")
    for line in errors:
        print("Error:", line)


def undo(immich, store, video_ids):
    entries = [entry for entry in store.saved if entry["video"] in video_ids]
    removed = 0
    for entry in entries:
        if entry["face"]:
            owner = None if entry["owner"] == immich.user else entry["owner"]
            try:
                immich.json("DELETE", f"/faces/{entry['face']}", {"force": False}, owner=owner)
            except ApiError as error:
                if error.status not in (400, 404):
                    raise
                print(f"{entry['name']}: esa cara ya no estaba.")
        store.remove_saved(entry)
        removed += 1
    print(f"Deshechas {removed} personas en vídeos.")


def main():
    parser = argparse.ArgumentParser(description="Busca a tu familia en los vídeos de Immich")
    parser.add_argument("carpeta", help='parte de la ruta de los vídeos, por ejemplo "DVD 09"')
    parser.add_argument("--immich", default="http://192.168.1.21:2283")
    parser.add_argument("--enlaces", help="dirección con la que abrir los vídeos, si no es la de Immich")
    parser.add_argument("--reconocimiento", default="http://localhost:3003")
    parser.add_argument("--fps", type=float, default=1.0, help="fotogramas por segundo que se miran")
    parser.add_argument("--limite", type=int, help="analizar solo los primeros vídeos")
    parser.add_argument("--fotos", type=int, default=25, help="fotos de cada persona con las que comparar")
    parser.add_argument("--datos", type=Path, default=Path.home() / "personas-en-videos")
    parser.add_argument("--puerto", type=int, default=8765)
    parser.add_argument("--marcas", type=Path, help="guardar las marcas de un archivo, sin analizar ni abrir la página")
    parser.add_argument("--solo-analizar", action="store_true", help="no abrir la página de revisión")
    parser.add_argument("--deshacer", action="store_true", help="quitar lo guardado en estos vídeos")
    options = parser.parse_args()

    if not shutil.which("ffmpeg"):
        sys.exit("Falta ffmpeg.")
    key = os.environ.get("IMMICH_API_KEY") or getpass.getpass("Clave API de Immich (no se ve al pegarla): ").strip()
    immich = Immich(options.immich, key)
    try:
        immich.user = immich.json("GET", "/users/me")["id"]
        # Los enlaces usan la dirección pública: Google no deja entrar por la de casa
        domain = (immich.json("GET", "/server/config").get("externalDomain") or "").rstrip("/")
        immich.public_url = (options.enlaces or domain or immich.url).rstrip("/")
        store = Store(options.datos)
        assets = sorted(
            immich.search(originalPath=options.carpeta, type="VIDEO"), key=lambda asset: asset["originalPath"]
        )[: options.limite]
        if not assets:
            sys.exit(f"No hay vídeos en Immich con «{options.carpeta}» en su ruta.")
        videos = {asset["id"] for asset in assets}
        if options.deshacer:
            return undo(immich, store, videos)

        config = immich.json("GET", "/system-config")["machineLearning"]["facialRecognition"]
        model = config["modelName"]
        recognizer = Recognizer(options.reconocimiento, model, config["minScore"])
        recognizer.ping()
        people = load_people(immich)
        print(f"{len(people)} personas con nombre en Immich.")
        if options.marcas:
            return save_marks(Review(immich, store, people, {}, videos, everything=True), options.marcas)
        references = load_references(immich, recognizer, store, people, options.fotos, model)
        settings = {"version": VERSION, "fps": options.fps, "model": model, "minScore": config["minScore"]}
        scan(immich, recognizer, store, assets, settings)
        review = Review(immich, store, people, references, videos)
        print()
    except ApiError as error:
        sys.exit(f"\nError {error.status}: {error}")

    levels = [item["level"] for item in review.pending()]
    print(
        f"Apariciones: {levels.count('sure')} claras, {levels.count('doubtful')} dudosas, "
        f"{levels.count('unknown')} sin reconocer y {levels.count('poor')} pequeñas o borrosas."
    )
    if not options.solo_analizar:
        try:
            serve(review, options.puerto).serve_forever()
        except KeyboardInterrupt:
            print("\nTerminado.")


if __name__ == "__main__":
    main()
