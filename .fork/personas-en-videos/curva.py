#!/usr/bin/env python3
"""Mide si se acierta más cuantas más caras con nombre tiene una persona. Solo lee, sin conectarse a nada."""

import random
import sys
from collections import Counter
from pathlib import Path

import personas_videos as pv

AMOUNTS = (1, 2, 3, 5, 10, 15, 20)
ROUNDS = 5
MAX_DISTANCE = 0.5  # el valor inicial de Immich


def outcome(distances, who):
    """Qué haría la herramienta con las distancias a las caras de cada persona"""
    ranking = sorted((sum(near) / len(near), p) for p, d in distances.items() if (near := sorted(d)[:2]))
    found = {"distance": ranking[0][0], "margin": ranking[1][0] - ranking[0][0]}
    clear = pv.level(found, {"seen": 2, "box": [0, 0, 1, 1], "size": [100, 100]})
    if clear not in ("sure", "doubtful"):
        return "sin proponer"
    return ("bien" if ranking[0][1] == who else "MAL") + (" y clara" if clear == "sure" else "")


def nearest(distances, who):
    """Qué haría Immich: la cara con nombre más parecida, si no pasa del límite"""
    distance, person = min((min(d), p) for p, d in distances.items() if d)
    return "sin reconocer" if distance > MAX_DISTANCE else "bien" if person == who else "MAL"


def table(title, tests, decide, everyone):
    print(f"\n{title}: {len(tests)} caras de {len({who for who, _ in tests})} personas")
    for amount in (*AMOUNTS, None):
        total = Counter()
        rounds = ROUNDS if amount else 1
        for _ in range(rounds):
            for who, distances in tests:
                few = {
                    p: random.sample(d, amount) if amount and len(d) > amount and (everyone or p == who) else d
                    for p, d in distances.items()
                }
                total[decide(few, who)] += 1
        whole = rounds * len(tests)
        print(f"  {amount or 'todas'}:", ", ".join(f"{k} {100 * v / whole:.1f} %" for k, v in sorted(total.items())))


def main():
    random.seed(1)
    folder = Path(sys.argv[1])
    photos = {}
    for path in folder.glob("caras-conocidas-*.json"):
        for photo, faces in pv.read_json(path, {}).items():
            for face in faces:
                if face["person"]:
                    photos.setdefault(face["person"], []).append((photo, pv.unit(face["embedding"])))

    def distances(vector, skip=None):
        return {p: [pv.distance(vector, v) for photo, v in faces if photo != skip] for p, faces in photos.items()}

    saved = pv.read_json(folder / "guardadas.json", [])
    measured = [(entry, distances(pv.unit(entry["center"]))) for entry in saved]
    # Las fotos van por identificador y lo guardado por nombre: se emparejan por parecido, y lo que no está claro se quita
    votes = {}
    for entry, far in measured:
        near = {p: sum(sorted(d)[:2]) / len(d[:2]) for p, d in far.items()}
        person = min(near, key=near.get)
        votes.setdefault(entry["person"], Counter())[person] += 1 / near[person] ** 4
    ids = {n: c.most_common(1)[0][0] for n, c in votes.items() if c.most_common(1)[0][1] > 0.6 * sum(c.values())}
    repeated = {p for p, times in Counter(ids.values()).items() if times > 1}
    ids = {name: person for name, person in ids.items() if person not in repeated}
    print("nombres", len(votes), "| emparejados con claridad", len(ids))

    enough = {p for p, faces in photos.items() if len(faces) > AMOUNTS[-1]}
    videos = [(ids[e["person"]], far) for e, far in measured if ids.get(e["person"]) in enough]
    table("Vídeos, con más o menos fotos de esa persona", videos, outcome, False)
    table("Vídeos, con más o menos fotos de todos", videos, outcome, True)

    faces = [(p, photo, v) for p in enough for photo, v in photos[p]]
    sample = random.sample(sorted(faces), min(500, len(faces)))
    others = [(p, distances(v, photo)) for p, photo, v in sample]
    table("Fotos como Immich, con más o menos fotos de esa persona", others, nearest, False)
    table("Fotos como Immich, con más o menos fotos de todos", others, nearest, True)


if __name__ == "__main__":
    main()
