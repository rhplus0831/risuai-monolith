"""Recheck the published large-file audit with Python 3 and Git."""
import csv
import re
import subprocess
from collections import Counter, defaultdict
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BASE = "433a985e0d7ed342f3b24d31fbf9d1e139870ec7"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT.parents[2])


def report(number):
    return next(ROOT.glob(f"{number:02}-*.md")).read_text()


with next(ROOT.glob("03-*.csv")).open(newline="") as stream:
    rows = list(csv.DictReader(stream))
files = {row["path"]: row for row in rows}
assert len(files) == len(rows)
production = {p for p, row in files.items() if row["category"] == "production"}
issues = Counter()
line_differences = {}


def compare(path, field, expected, actual):
    if expected != actual:
        if field == "totalLines":
            line_differences[path] = (expected, actual)
        if issues[field] < 4:
            print(path, field, "expected", expected, "published", actual)
        issues[field] += 1


def check_sizes():
    tree = git("ls-tree", "-r", "--name-only", BASE).decode().splitlines()
    print("Tracked, CSV, production:", len(tree), len(files), len(production))
    assert files.keys() <= set(tree)
    objects = "".join(f"{BASE}:{path}\n" for path in files)
    with subprocess.Popen(["git", "cat-file", "--batch"], cwd=ROOT.parents[2],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
        # Use a single batch for all blobs.
        stream = BytesIO(process.communicate(objects.encode())[0])
    for path, row in files.items():
        size = int(stream.readline().split()[-1])
        blob = stream.read(size)
        assert stream.read(1) == b"\n"
        for key, value in [("bytes", size), ("totalLines", blob.count(b"\n")),
                           ("estTokensChars4", (size + 3) // 4)]:
            compare(path, key, value, int(row[key]))
        if row["codeLines"] and row["ext"] != ".svelte":
            lines = sum(int(row[key]) for key in ("codeLines", "blankLines", "commentLines"))
            compare(path, "lexical sum", int(row["totalLines"]), lines)


def check_history():
    cutoff = int(git("show", "-s", "--format=%ct", BASE))
    ignored = set(re.findall(r"^[0-9a-f]{40}$", git("show", BASE + ":.git-blame-ignore-revs").decode(), re.M))
    history = git("log", "--no-merges", "-M", "--numstat", "--format=%x1e%H %ct",
                  f"--since=@{cutoff - 90 * 86400}", BASE).decode()
    stats = defaultdict(Counter)
    partners = defaultdict(set)
    names = {path: path for path in files}
    # Follow renames backward, keeping separate histories across ignored commits.
    raw = names.copy()
    windows = Counter()
    for index, commit in enumerate(history.split("\x1e")[1:]):
        header, *lines = commit.strip().splitlines()
        sha, timestamp = header.split()
        periods = ["90dRaw"]
        if sha not in ignored:
            periods.append("90d")
            if int(timestamp) >= cutoff - 30 * 86400:
                periods.append("30d")
            if index < 100:
                periods.append("100c")
        windows.update(periods)
        changed = {}
        unfiltered = {}
        for line in filter(None, lines):
            added, deleted, path = line.split("\t")
            old = re.sub(r"\{([^{}]*) => [^{}]*\}", r"\1", path).split(" => ")[0].replace("//", "/")
            path = re.sub(r"\{[^{}]* => ([^{}]*)\}", r"\1", path).split(" => ")[-1].replace("//", "/")
            if old != path:
                raw[old] = raw.pop(path, path)
                if sha not in ignored:
                    names[old] = names.pop(path, path)
            delta = (int(added.replace("-", "0")), int(deleted.replace("-", "0")))
            unfiltered[raw.get(old, path)] = delta
            path = names.get(old, path)
            changed[path] = delta
        for path in files.keys() & unfiltered.keys():
            stats[path]["commits90dRaw"] += 1
            stats[path]["churn90dRaw"] += sum(unfiltered[path])
        for path in files.keys() & changed.keys():
            added, deleted = changed[path]
            for period in periods[1:]:
                for key, value in (("commits", 1), ("added", added), ("deleted", deleted),
                                   ("net", added - deleted), ("churn", added + deleted)):
                    stats[path][key + period] += value
            if sha not in ignored and len(changed) <= 50:
                partners[path].update(changed.keys() - {path})

    print("Git windows:", windows)
    for path, row in files.items():
        for key in row:
            if re.fullmatch(r"(commits|added|deleted|net|churn)(30d|90d|90dRaw|100c)", key):
                compare(path, key, stats[path][key], int(row[key]))
        compare(path, "cochangeDistinct90d", len(partners[path]), int(row["cochangeDistinct90d"]))


def select():
    targets = set()
    rules = Counter()
    for path in production:
        row = files[path]
        size = int(row["totalLines"])
        if size >= 2000:
            rules["T1" if size >= 5000 else "T2"] += 1
            targets.add(path)
        elif size >= 1000:
            rules["T3 pool"] += 1
            criteria = (int(row["commits90d"]) >= 60, int(row["commits30d"]) >= 30,
                        int(row["commits100c"]) >= 5, int(row["maxCyclomatic"] or 0) >= 100
                        or int(row["maxCognitive"] or 0) >= 200, int(row["net30d"]) >= 1000)
            if any(criteria):
                targets.add(path)
                rules["T3 selected"] += 1
                rules.update(f"C{i}" for i, match in enumerate(criteria, 1) if match)
    print("Selection:", rules)
    return targets


def check_tables(targets):
    master, matrix = {}, {}
    summary = defaultdict(Counter)
    groups = defaultdict(set)
    for line in report(5).splitlines():
        if not line.startswith("| "):
            continue
        cols = [s.strip().replace("*", "") for s in line.strip("|").split("|")]
        if cols[0].isdigit():
            path = cols[2].split("`")[1]
            master[path] = cols
            priority = cols[1]
            groups[priority].add(path)
            row = files[path]
            for key, value in zip(("totalLines", "commits30d", "commits90d", "commits100c",
                                   "maxCyclomatic", "inclMaxCyclomatic"),
                                  [cols[3].replace(",", ""), *cols[5].split("/"), *cols[6].split("/")]):
                compare(path, key + " in master", row[key], value)
            for key in ("totalLines", "estTokensChars4", "commits30d", "commits90d"):
                summary[priority][key] += int(row[key])
        elif cols[0].startswith("[`"):
            path = cols[0].split("`")[1]
            matrix[path] = cols
    for line in report(5).splitlines():
        if line.startswith("| **P"):
            parts = line.replace("*", "").replace("~", "").replace(",", "").split("|")
            group = parts[1].strip()
            published = list(map(int, parts[3:8]))
            compare(group, "group summary", [len(groups[group]), *summary[group].values()], published)
    print("Groups:", dict(summary))
    for metric in ("commits30d", "churn30d"):
        top = sorted(production, key=lambda path: int(files[path][metric]), reverse=True)[:10]
        print(metric, "top ten outside P0/P1:", [(p, files[p][metric], master[p][1])
              for p in top if master[p][1] not in {"P0", "P1"}])
    print("AST rows:", sum(bool(row["callableCountAll"]) for row in rows))
    print("Non-Svelte lexical rows:", sum(bool(row["codeLines"]) and row["ext"] != ".svelte" for row in rows))
    print("Verdicts:", Counter(cols[9] for cols in master.values()))
    below = Counter()
    assert targets == master.keys() == matrix.keys()
    assert {p for p, row in files.items() if row["inclMaxCyclomatic"]} == targets
    assert {x.name for x in (ROOT / "targets").glob("*.md")} == {
        p.replace("/", "__").replace(".", "__") + ".md" for p in targets}
    overrides = {"server/src/app.ts", "server/src/llm/openAI/requests.ts"}
    maxima = [25, 20, 15, 15, 15, 10, 25, 20, 20, 15, 10, 10]
    for path, cols in master.items():
        row = files[path]
        m = matrix[path]
        n, r = map(int, cols[10:12])
        scores = list(map(int, m[2:8] + m[9:15]))
        for prefix in ("max", "inclMax"):
            cyc = int(row[prefix + "Cyclomatic"])
            cog = int(row[prefix + "Cognitive"])
            minimum = 0
            for cc, cognitive, lower in [(21, 26, 3), (41, 56, 6), (76, 111, 10), (141, 251, 13)]:
                if cyc >= cc or cog >= cognitive:
                    minimum = lower
            if scores[2] < minimum:
                below[prefix] += 1
        compare(path, "necessity", n, sum(scores[:6]))
        compare(path, "risk", r, sum(scores[6:]))
        compare(path, "matrix totals", [n, r], [int(m[8]), int(m[15])])
        assert all(0 <= s <= limit for s, limit in zip(scores, maxima))
        size = int(row["totalLines"])
        compare(path, "size score", 2 + sum(size >= x for x in (1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000)), scores[5])
        if n < 38 or cols[9] == "Keep as is":
            priority = "P4"
        elif n >= 80 or (n >= 75 and (int(row["commits30d"]) >= 30 or int(row["commits100c"]) >= 5)):
            priority = "P0"
        elif n >= 65:
            priority = "P1"
        elif n >= 50 and (r >= 55 or scores[8] >= 12 or path in overrides):
            priority = "P2"
        else:
            priority = "P3"
        compare(path, "priority", priority, cols[1])
        compare(path, "matrix priority", priority, m[1])
        dossier = (ROOT / cols[2].split("](")[1][:-1]).read_text().split("### 11. Scoring Breakdown")[1]
        details = [(int(a), int(b)) for a, b in re.findall(r"\| *(\d+) *\| *(\d+) *\|", dossier.replace("**", ""))]
        compare(path, "dossier", list(zip(maxima, scores)), [x for x in details if x[0] != 100])
        totals = [b for a, b in details if a == 100] or list(map(int, re.findall(r"\x60(\d+) / 100\x60", dossier)))
        compare(path, "dossier totals", [n, r], totals)
    print("Below complexity anchors if applied mechanically:", below)
    waves = re.split(r"^## Wave [1-4] ", report(6), flags=re.M)[1:]
    for i, wave in enumerate(waves):
        if i == 3:
            wave = wave.split("## 3.")[0]
        for line in wave.splitlines():
            if not re.match(r"^(?:\||-|\d+\.) \*\*", line):
                continue
            priority = "P" + str(i) if i != 3 else line[4:6]
            if i < 2:
                line = line.split(" (")[0]
            else:
                line = re.sub(r"\([^()]*\)", "", line)
            for entry in re.findall(r"\x60([^\x60]+)\x60", line):
                if entry.endswith((".svelte", ".ts")):
                    matches = [p for p in groups[priority] if p.endswith("/" + entry) or p == entry]
                    if len(matches) == 1:
                        groups[priority].remove(matches[0])
    print("Missing from waves:", dict(groups))
    assert not any(groups.values())


if __name__ == "__main__":
    check_sizes()
    check_history()
    check_tables(select())
    print("Differences:", issues)
    assert issues == {"totalLines": 4}
    assert line_differences == {
        "src/ts/rpack/LICENSE_MIT": (20, 21),
        "src/ts/rpack/LICENSE": (5, 6),
        "src/ts/rpack/README": (4, 5),
        "src/ts/rpack/rpack_map.bin": (2, 3),
    }
