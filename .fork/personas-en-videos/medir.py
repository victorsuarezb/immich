#!/usr/bin/env python3
"""Mide los resultados ya guardados, sin conectarse a Immich ni cambiar nada. No enseña nombres."""

import random
import sys
from collections import Counter
from pathlib import Path

import personas_videos as pv


def spread(values):
    values = sorted(values)
    if not values:
        return "-"
    return " ".join(f"p{p}={values[min(len(values) - 1, len(values) * p // 100)]:.2f}" for p in (5, 25, 50, 75, 95))


def nearest(vector, references, skip=None):
    ranking = []
    for person, faces in references.items():
        best = sorted(pv.distance(vector, v) for photo, v in faces if photo != skip)[:2]
        if best:
            ranking.append((sum(best) / len(best), person))
    ranking.sort()
    return ranking


def main():
    folder, part = Path(sys.argv[1]), sys.argv[2]
    random.seed(1)
    references = {}
    for path in folder.glob("caras-conocidas-*.json"):
        for photo, faces in pv.read_json(path, {}).items():
            for face in faces:
                if face["person"]:
                    references.setdefault(face["person"], []).append((photo, pv.unit(face["embedding"])))
    print("personas", len(references), "caras", sum(map(len, references.values())))
    print("fotos por persona", spread([len(faces) for faces in references.values()]))

    faces = [(person, photo, v) for person, group in references.items() for photo, v in group if len(group) > 3]
    same, other, right = [], [], 0
    sample = random.sample(faces, min(400, len(faces)))
    for person, photo, vector in sample:
        ranking = nearest(vector, references, photo)
        same += [d for d, p in ranking if p == person]
        other.append(min(d for d, p in ranking if p != person))
        right += ranking[0][1] == person
    print(f"fotos: aciertos {right}/{len(sample)} | misma {spread(same)} | otra {spread(other)}")

    videos = [video for video in pv.Store(folder).results() if part in video["path"]]
    rows, joined = [], []
    for video in videos:
        centers = [pv.unit(item["center"]) for item in video["appearances"]]
        for index, item in enumerate(video["appearances"]):
            ranking = nearest(centers[index], references)
            height = (item["box"][3] - item["box"][1]) * item["size"][1]
            rows.append((item["seen"], height, ranking[0][0], ranking[1][0] - ranking[0][0], video["name"]))
            rest = [pv.distance(centers[index], c) for i, c in enumerate(centers) if i != index]
            if rest:
                joined.append(min(rest))
    print("vídeos", len(videos), "apariciones", len(rows))
    print("veces vista", Counter("1" if r[0] == 1 else "2" if r[0] == 2 else "3-5" if r[0] < 6 else "6+" for r in rows))
    print("alto de la cara en píxeles", spread([r[1] for r in rows]))
    print("a la aparición más parecida del mismo vídeo", spread(joined))
    for low, high in ((0, 30), (30, 50), (50, 80), (80, 120), (120, 600)):
        for few in (True, False):
            some = [r for r in rows if low <= r[1] < high and (r[0] < 3) == few]
            near = Counter(next((str(t) for t in (0.42, 0.5, 0.58, 0.65, 0.7) if r[2] <= t), "más") for r in some)
            print(f"alto {low}-{high}, {'1-2' if few else '3+'} veces: {len(some)} | {dict(sorted(near.items()))}")
    print("distancia", spread([r[2] for r in rows]), "| ventaja", spread([r[3] for r in rows]))
    print("apariciones por vídeo", spread(list(Counter(r[4] for r in rows).values())))


if __name__ == "__main__":
    main()
