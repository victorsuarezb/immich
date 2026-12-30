#!/usr/bin/env python3
"""Compara lo que propone la herramienta con unas marcas ya revisadas, sin conectarse a nada ni cambiar nada."""

import sys
from collections import Counter
from pathlib import Path

import personas_videos as pv


def main():
    folder, part, marks = Path(sys.argv[1]), sys.argv[2], pv.read_json(Path(sys.argv[3]), [])
    references = {}
    for path in folder.glob("caras-conocidas-*.json"):
        for faces in pv.read_json(path, {}).values():
            for face in faces:
                references.setdefault(face["person"], []).append(pv.unit(face["embedding"]))
    items = {}
    for video in pv.Store(folder).results():
        if part in video["path"]:
            for item in video["appearances"]:
                items[item["key"]] = {**item, "video": video["id"], "center": pv.unit(item["center"])}
    truth = {mark["key"]: mark["person"] for mark in marks if mark["key"] in items}
    print("marcas", len(marks), "encontradas", len(truth), "de", len(items))

    found = {key: pv.match(item["center"], references) for key, item in items.items()}
    # Aquí no hay nombres: cada nombre es la persona de las fotos que más se le parece casi siempre
    ids = {}
    for name in set(truth.values()):
        votes = Counter()
        for key, value in truth.items():
            if value == name:
                votes[found[key]["person"]] += 1 / found[key]["distance"] ** 4
        ids[name] = votes.most_common(1)[0][0]
    print("nombres", len(ids), "personas distintas", len(set(ids.values())))

    def report(title, results):
        rows = Counter()
        for key, name in truth.items():
            level = pv.level(results[key], items[key])
            right = results[key]["person"] == ids[name]
            rows[level if level in ("unknown", "poor") else f"{level} {'bien' if right else 'MAL'}"] += 1
        total = Counter(pv.level(results[key], items[key]) for key in items)
        print(f"{title}\n  marcadas: {dict(sorted(rows.items()))}\n  todas: {dict(sorted(total.items()))}")

    report("Solo con las fotos", found)

    learned = {}
    for key, item in items.items():
        extra = {person: list(vectors) for person, vectors in references.items()}
        for other, name in truth.items():
            if items[other]["video"] != item["video"]:
                extra[ids[name]].append(items[other]["center"])
        learned[key] = pv.match(item["center"], extra)
    report("Con las fotos y las marcas de los otros vídeos", learned)

    missed = [items[key] for key in truth if pv.level(learned[key], items[key]) == "poor"]
    print("marcadas que quedarían plegadas:", sorted((round(pv.height(i)), i["seen"]) for i in missed))
    grid = Counter()
    for key, item in items.items():
        if pv.level(learned[key], item) not in ("unknown", "poor"):
            continue
        for tall in (50, 60, 80, 100):
            for seen in (1, 2, 3, 5):
                if pv.height(item) >= tall and item["seen"] >= seen:
                    grid[(tall, seen)] += 1
                    grid[(tall, seen, "marcadas")] += key in truth
    for tall in (50, 60, 80, 100):
        line = [f"{seen}+ veces: {grid[(tall, seen)]} ({grid[(tall, seen, 'marcadas')]} marcadas)" for seen in (1, 2, 3, 5)]
        print(f"desconocidas de {tall}+ px:", ", ".join(line))
    for limit in (0.42, 0.48, 0.52, 0.55, 0.6, 0.65, 0.7):
        for margin in (0.0, 0.05, 0.1, 0.15):
            some = [k for k in truth if learned[k]["distance"] <= limit and learned[k]["margin"] >= margin]
            right = sum(learned[k]["person"] == ids[truth[k]] for k in some)
            every = sum(f["distance"] <= limit and f["margin"] >= margin for f in learned.values())
            print(f"  distancia {limit} ventaja {margin}: {right}/{len(some)} bien, {every} en total")


if __name__ == "__main__":
    main()
