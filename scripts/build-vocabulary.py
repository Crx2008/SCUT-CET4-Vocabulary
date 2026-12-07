import argparse
import csv
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pdfplumber
from wordfreq import zipf_frequency

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
WORD_ID = re.compile(r"[a-z][a-z0-9'. -]*$")
PARTS_OF_SPEECH = re.compile(r"(?<![a-z])(?:adj|adv|n|v|prep|conj|det|pron)\.")
LEVELS = {"A1": 1, "A2": 2, "B1": 3, "B2": 4, "C1": 5, "C2": 6}
OXFORD_ENTRY = re.compile(
    r"^([\w.,'’ -]+?)(?:\s*\([^)]*\))?\s+"
    r"(?:adj\.|adv\.|conj\.|det\.|exclam\.|n\.|num\.|prep\.|pron\.|v\.|"
    r"number\b|(?:in)?definite article\b|modal v\.|auxiliary v\.|infinitive marker\b)"
)
OXFORD_COLUMNS = (39, 169, 300, 430, 560)
SHORT_SPELLINGS = {"cigaret": "cigarette", "enrol": "enroll"}
SPELLING_ENDINGS = (
    ("our", "or"), ("re", "er"), ("ise", "ize"), ("yse", "yze"),
    ("ogue", "og"), ("lled", "led"), ("lling", "ling"), ("ence", "ense"),
    ("isation", "ization"), ("ising", "izing"),
)
ORIGINAL_CORPUS_LIMIT = 1250
FREQUENT_MIN_PAPERS = 5
PAPERS = 31
LEXEME_ID = re.compile(r"[a-z]{2,}(?:[-'][a-z]+)*$")
ZH_TEXT = re.compile(r"[\u3400-\u9fff]")
DICT_POS = re.compile(r"^\s*(?:(a|ad|adj|adv|n|v|vi|vt|prep|conj|det|pron|num|int|pl|abbr)\.\s*)+")
DICT_SENSE_BREAK = re.compile(r"[,;；，、](?![^()（）]*[)）])")
DICT_POS_LABELS = {"a": "adj", "ad": "adv", "vi": "v", "vt": "v", "pl": "n"}
VERB_PHRASE_GROUPS = {"动词短语", "常用搭配"}
MATERIALS = (
    ("大学英语四级高频词汇.docx", False),
    ("大学英语四级重难词汇.docx", True),
)


def clean(text):
    return re.sub(r"\s+", " ", text or "").strip()


def key(text):
    return clean(unicodedata.normalize("NFKC", text).casefold().replace("’", "'"))


def gloss(text):
    return clean(text).replace("；", "、").replace(";", "、").strip("、；。 ")


def valid_alternate(word, other):
    if not WORD_ID.fullmatch(other) or other == word:
        return False
    return any(
        word.endswith(a) and other.endswith(b) and word[:-len(a)] == other[:-len(b)]
        for pair in SPELLING_ENDINGS
        for a, b in (pair, pair[::-1])
    )


def read_outline(path):
    words = {}
    core_ids = set()
    document = json.loads(path.read_text(encoding="utf-8-sig"))
    for row in document["四六级词汇词频排序表"]:
        word = clean(row["单词"])
        word_id = key(word)
        definition = gloss(row["释义"])
        if not word_id or not definition:
            continue
        core = row["六级"] != "★"
        if core:
            core_ids.add(word_id)
        band = LEVELS.get(row["CEFR等级"], 0)
        spellings = [
            alt for alt in re.split(r"[,，/、;； ]+", key(row["其他拼写"] or ""))
            if valid_alternate(word_id, alt)
        ]
        if word_id in words:
            kept = words[word_id]
            if definition not in kept["gloss"].split("、"):
                kept["gloss"] = f'{kept["gloss"]}、{definition}'
            kept["core"] |= core
            continue
        words[word_id] = {
            "id": word_id,
            "word": word,
            "gloss": definition,
            "ipa": clean(row["英式音标"]).replace(";", " "),
            "accent": "英",
            "category": clean(row["分类名称"]),
            "band": band,
            "core": core,
            "spellings": spellings,
        }
    return words, core_ids


def read_frequency(path):
    with path.open(encoding="utf-8-sig") as file:
        return {
            key(row["word"]): (int(row["doc_freq"]), int(row["term_freq"]))
            for row in csv.DictReader(file)
        }


def read_exam_texts(path):
    sets = defaultdict(list)
    with ZipFile(path) as source:
        for name in source.namelist():
            match = re.fullmatch(r"(?:[^/]+/)?corpus/(?:listening|papers)/(cet4_20(?:2[1-5])_\d{2}_\d+)(?:_ans)?\.txt", name)
            if match:
                text = source.read(name).decode("utf-8-sig").replace("\r\n", "\n")
                sets[match[1]].append(text)
    # The word-frequency table excludes the same writing-prompt-only sets.
    texts = [
        "\n\n".join(parts).casefold().replace("’", "'")
        for parts in sets.values() if sum(map(len, parts)) >= 3000
    ]
    if len(texts) != PAPERS:
        raise ValueError(f"Expected {PAPERS} exam sets, got {len(texts)}")
    return texts


def exact_exam_frequency(phrase, exams, initial_forms=()):
    tokens = list(map(re.escape, phrase.split()))
    if initial_forms:
        tokens[0] = "(?:" + "|".join(map(re.escape, sorted(initial_forms))) + ")"
    pattern = re.compile(r"(?<![a-z'-])" + r"\s+".join(tokens) + r"(?![a-z'-])")
    counts = [sum(1 for _ in pattern.finditer(exam)) for exam in exams]
    return sum(count > 0 for count in counts), sum(counts)


def dictionary_meaning(translation):
    senses = []
    positions = []
    for line in translation.replace(r"\n", "\n").splitlines():
        line = line.strip()
        if not line or line.startswith("["):
            continue
        prefix = DICT_POS.match(line)
        if prefix:
            position = prefix[1]
            positions.append(DICT_POS_LABELS.get(position, position) + ".")
            line = line[prefix.end():]
        for part in DICT_SENSE_BREAK.split(line):
            sense = clean(part).strip("。 ")
            if ZH_TEXT.search(sense) and sense not in senses:
                senses.append(sense)
    return "、".join(senses[:4]), list(dict.fromkeys(positions))


def read_dictionary_additions(path, excluded, frequency, levels, verb_heads):
    additions = {}
    verb_forms = {"be": {"be", "am", "is", "are", "was", "were", "been", "being"}}
    with path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            word = row["word"].strip()
            if word in verb_heads and word not in verb_forms:
                verb_forms[word] = {word} | {
                    form[2:] for form in row["exchange"].split("/")
                    if form[:2] in ("i:", "p:", "d:", "3:") and LEXEME_ID.fullmatch(form[2:])
                }
            if word in excluded or not LEXEME_ID.fullmatch(word):
                continue
            papers = frequency.get(word, (0, 0))[0]
            level = levels.get(word, 0)
            tags = set(row["tag"].split())
            if not (papers or level or "cet4" in tags):
                continue
            modern_rank = int(row["frq"] or 0)
            historical_rank = int(row["bnc"] or 0)
            common = 0 < modern_rank <= 18000 or 0 < historical_rank <= 14000
            attested = (papers >= 2 and (common or level)) or (papers > 0 and level >= 3)
            if not ("cet4" in tags or attested or (level >= 4 and "cet6" in tags)):
                continue
            root = next((value[2:] for value in row["exchange"].split("/") if value.startswith("0:")), word)
            if root != word and not level and "cet4" not in tags:
                continue
            definition, positions = dictionary_meaning(row["translation"])
            if not definition:
                continue
            item = {"word": word, "gloss": definition, "cet4": "cet4" in tags, "pos": positions}
            phonetic = row["phonetic"].strip(" /[]")
            if phonetic and any(char.isalpha() for char in phonetic):
                item["ipa"] = "/" + phonetic.translate(str.maketrans({"ә": "ə", "'": "ˈ", ":": "ː"})) + "/"
            additions[word] = item
    return additions, verb_forms


def read_phrases(path):
    phrases = {}
    category = ""
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("# "):
            category = line[2:]
        elif line.strip():
            phrase, meaning, usage = line.split("|", 2)
            word_id = key(phrase)
            if " " not in word_id or word_id in phrases or not meaning or not usage:
                raise ValueError(f"Invalid or duplicate phrase: {phrase}")
            phrases[word_id] = {"word": phrase, "gloss": meaning, "detail": usage, "category": category, "pos": ["phrase"]}
    return phrases


def oxford_lines(path, first_page_top):
    # Read each printed column in order before going to the next page.
    with pdfplumber.open(path) as pdf:
        for i, page in enumerate(pdf.pages):
            for left, right in zip(OXFORD_COLUMNS, OXFORD_COLUMNS[1:]):
                column = page.crop((left, first_page_top if i == 0 else 33, right, 803))
                yield from column.extract_text(x_tolerance=1.8, y_tolerance=2).splitlines()


def oxford_headwords(entry):
    return [key(re.sub(r"\d+$", "", word)) for word in entry.split(", ")]


def read_oxford_core(path):
    levels = {}
    band = 0
    for line in oxford_lines(path, 137):
        if line in LEVELS:
            band = LEVELS[line]
        elif band and (match := OXFORD_ENTRY.match(line)):
            for word in oxford_headwords(match[1]):
                levels.setdefault(word, band)
    if len(levels) < 2900 or any(levels.get(word) != 1 for word in ("good", "part", "time")):
        raise ValueError(f"Unexpected Oxford 3000 layout or edition: {len(levels)} entries")
    return levels


def read_oxford_advanced(path):
    levels = {}
    for line in oxford_lines(path, 125):
        bands = re.findall(r"\b(?:B2|C1)\b", line)
        if bands and (match := OXFORD_ENTRY.match(line)):
            band = min(LEVELS[value] for value in bands)
            for word in oxford_headwords(match[1]):
                levels[word] = min(levels.get(word, band), band)
    if len(levels) < 1970 or levels.get("undermine") != 5:
        raise ValueError(f"Unexpected Oxford 5000 layout or edition: {len(levels)} entries")
    return levels


def difficulty_score(word, spellings, levels, outline_band):
    variants = {word, *spellings}
    if word in SHORT_SPELLINGS:
        variants.add(SHORT_SPELLINGS[word])
    if "-" in word:
        variants.update((word.replace("-", ""), word.replace("-", " ")))
    for british, american in SPELLING_ENDINGS:
        for original, alternate in ((british, american), (american, british)):
            if word.endswith(original):
                spelling = word[:-len(original)] + alternate
                if spelling in levels:
                    variants.add(spelling)
    band = min((levels[variant] for variant in variants if variant in levels), default=0)
    zipf = max(zipf_frequency(spelling, "en") for spelling in variants)
    rarity = max(0, min(1, (5.7 - zipf) / 3.4))
    if band:
        return round(8 + 15 * (band - 1) + 24 * rarity)
    frequency_estimate = 7 + 81 * max(0, min(1, (6.1 - zipf) / 4.2))
    # Use the outline's estimate as a secondary signal where Oxford has no grade.
    if outline_band:
        outline_estimate = 8 + 15 * (outline_band - 1) + 24 * rarity
        return round(0.7 * frequency_estimate + 0.3 * outline_estimate)
    return round(frequency_estimate)


def read_material(path, hard):
    with ZipFile(path) as doc:
        xml = ET.fromstring(doc.read("word/document.xml"))
    entries = {}
    word = None
    for paragraph in xml.findall("./w:body/w:p", NS):
        style = paragraph.find("./w:pPr/w:pStyle", NS)
        style_name = style.get(f"{{{NS['w']}}}val") if style is not None else ""
        runs = [part.text or "" for part in paragraph.findall(".//w:t", NS)]
        text = "".join(runs).strip()
        if style_name == "Heading2" and len(runs) >= 2:
            word = key(runs[0])
            metadata = re.sub(r"\s+\d+/31\s+套$", "", "".join(runs[1:])).strip()
            positions = list(dict.fromkeys(PARTS_OF_SPEECH.findall(metadata)))
            entries[word] = {
                "word": runs[0],
                "ipa": clean(metadata),
                "accent": "美",
                "pos": positions,
                "hard": hard,
                "detail": "",
                "examples": [],
            }
        elif word and style_name == "WordMeaning":
            entries[word]["detail"] = text
        elif word and style_name == "WordExample":
            entries[word]["examples"].append([text, ""])
        elif word and style_name == "WordTranslation":
            entries[word]["examples"][-1][1] = text
    return entries


def read_supplement(path):
    supplemental = {}
    word = None
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        heading = re.fullmatch(r"\[\d+\] (.+)", line)
        if heading:
            word = key(heading[1])
        elif word and line.startswith("释义: "):
            definition = re.sub(r"\[[^\]]+\]|\b(?:adj|adv|num|prep|conj|pron|art|n|v|vt|vi)\.", "", line[4:])
            # Retain concise Chinese meaning fragments. The source examples stay outside this dataset.
            senses = [clean(part) for part in re.split(r"[;；,.。]", definition)]
            senses = [sense for sense in senses if re.search(r"[\u3400-\u9fff]", sense)]
            if senses:
                supplemental[word] = "、".join(senses[:4])
    return supplemental


def make_vocabulary(args):
    outline, core_ids = read_outline(args.outline)
    frequency = read_frequency(args.frequency)
    exams = read_exam_texts(args.corpus)
    # These plurals can be mis-lemmatized to different dictionary entries.
    for form in ("data", "datum", "datums", "species", "specie"):
        frequency[form] = exact_exam_frequency(form, exams)
    oxford_core = read_oxford_core(args.oxford_core)
    oxford_advanced = read_oxford_advanced(args.advanced)
    difficulty_levels = oxford_advanced | oxford_core
    brief = dict(
        line.split("|", 1)
        for line in args.meanings.read_text(encoding="utf-8").splitlines()
        if line.strip()
    )
    if args.materials:
        materials = {}
        for name, hard in MATERIALS:
            materials.update(read_material(args.materials / name, hard))
    else:
        materials = json.loads(args.lecture_data.read_text(encoding="utf-8"))
    assert len(materials) == 419, len(materials)
    assert all(item["detail"] and item["examples"] for item in materials.values())
    assert all(word in brief for word, item in materials.items() if item["hard"])

    supplemental = read_supplement(args.supplement)
    ids = core_ids | materials.keys()
    # Include well-attested dictionary headwords missing from the four-level outline.
    corpus_candidates = sorted(frequency, key=lambda word: (*frequency[word], word), reverse=True)[:ORIGINAL_CORPUS_LIMIT]
    ids |= {
        word for word in corpus_candidates
        if WORD_ID.fullmatch(word) and (word in outline or word in supplemental)
    }
    aliases = {alt for word_id in ids for alt in outline.get(word_id, {}).get("spellings", [])}
    phrases = read_phrases(args.phrases)
    phrase_heads = {
        word_id: word_id.split()[0]
        for word_id, row in phrases.items() if row["category"] in VERB_PHRASE_GROUPS or word_id.startswith("be ")
    }
    additions, verb_forms = read_dictionary_additions(
        args.dictionary, ids | aliases, frequency, difficulty_levels, set(phrase_heads.values())
    )
    ids |= additions.keys() | phrases.keys()
    phrase_counts = {
        word_id: exact_exam_frequency(word_id, exams, verb_forms.get(phrase_heads.get(word_id), ()))
        for word_id in phrases
    }
    words = []
    for word_id in sorted(ids):
        material = materials.get(word_id, {})
        extra = additions.get(word_id, {})
        phrase = phrases.get(word_id, {})
        row = outline.get(word_id) or extra or phrase
        definition = brief.get(word_id) or phrase.get("gloss") or row.get("gloss") or supplemental.get(word_id)
        if not definition:
            raise ValueError(f"No definition for {word_id}")
        papers, occurrences = phrase_counts.get(word_id, frequency.get(word_id, (0, 0)))
        word = material.get("word") or row.get("word") or word_id
        outline_band = row.get("band", 0)
        difficulty = difficulty_score(word_id, row.get("spellings", []), difficulty_levels, outline_band or (3 if phrase else 0))
        hard = bool(material.get("hard") or (
            not material and not phrase and (
                (papers and difficulty >= 54 and word_id not in oxford_core and
                 (word_id in oxford_advanced or outline_band >= 5)) or
                (difficulty >= 65 and (papers or word_id in core_ids or extra.get("cet4") or word_id in oxford_advanced)
                 and (difficulty_levels.get(word_id, 0) >= 4 or outline_band >= 5))
            )
        ))
        entry = {
            "id": word_id,
            "word": word,
            "gloss": definition,
            "papers": papers,
            "occurrences": occurrences,
            "hard": hard,
            "difficulty": difficulty,
            "frequent": papers >= FREQUENT_MIN_PAPERS,
        }
        if phrase:
            entry["phrases"] = True
        for field in ("ipa", "accent", "category", "pos", "spellings", "detail", "examples"):
            if value := material.get(field) or phrase.get(field) or row.get(field) or extra.get(field):
                entry[field] = value
        base_gloss = row.get("gloss")
        if base_gloss and base_gloss != definition and word_id in brief:
            entry["baseGloss"] = base_gloss
        words.append(entry)

    meta = {
        "papers": PAPERS,
        "outline": len(core_ids),
        "headwords": len(words) - len(phrases),
        "phrases": len(phrases),
        "frequent": sum(row["frequent"] for row in words),
        "frequentMinPapers": FREQUENT_MIN_PAPERS,
        "hard": sum(row["hard"] for row in words),
        "extended": len(materials),
        "license": "CC BY-NC-SA 4.0",
        "outlineSource": "https://github.com/exam-data/CETVocabulary",
    }
    assert core_ids <= {row["id"] for row in words}
    assert len(words) == len({row["id"] for row in words})
    assert all(0 <= row["papers"] <= PAPERS for row in words)
    assert all(ZH_TEXT.search(row["gloss"]) for row in words)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({"meta": meta, "words": words}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"total": len(words), **meta}, ensure_ascii=False))


if __name__ == "__main__":
    project = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument("--outline", type=Path, required=True)
    parser.add_argument("--frequency", type=Path, required=True)
    parser.add_argument("--supplement", type=Path, required=True)
    parser.add_argument("--dictionary", type=Path, required=True, help="ECDICT ecdict.csv")
    parser.add_argument("--corpus", type=Path, required=True, help="ZIP containing the corpus/papers and corpus/listening text files")
    parser.add_argument("--advanced", type=Path, required=True, help="American Oxford 5000 supplemental PDF")
    parser.add_argument("--oxford-core", type=Path, required=True, help="American Oxford 3000 by CEFR level PDF")
    parser.add_argument("--meanings", type=Path, default=project / "scripts/short-meanings.txt")
    parser.add_argument("--phrases", type=Path, default=project / "scripts/exam-phrases.txt")
    parser.add_argument("--lecture-data", type=Path, default=project / "scripts/lecture-entries.json")
    parser.add_argument("--materials", type=Path, help="Optional directory with local Word source files")
    parser.add_argument("--output", type=Path, default=project / "dist/words.json")
    make_vocabulary(parser.parse_args())
