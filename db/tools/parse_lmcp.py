"""Turn the EFDA "List of Medicines for Community Pharmacy" (LMCP, 5th edition,
October 2021) into db/reference/lmcp.json.

    pdftotext -layout List-of-Medicines-for-Community-Pharmacy.pdf lmcp.txt
    python db/tools/parse_lmcp.py lmcp.txt > db/reference/lmcp.json

One row per medicine and dosage form, e.g.
    {"section": "AI101", "section_name": "Pencillins", "chapter": "AI000",
     "chapter_name": "Anti-infectives", "generic": "Amoxicillin", "aware": "Access",
     "form": "Capsule", "strengths": "250mg; 500mg"}

The PDF is a two-column layout (generic name | dosage forms and strengths) with
wrapped lines, page breaks inside entries and footnotes, so the parser works
on column positions rather than on whole lines.
"""
from __future__ import annotations

import json
import re
import sys

SECTION = re.compile(r"^([A-Z]{2})?\s?\.?\s?(\d{2,4})\s*\.?\s*([A-Za-z].*)$")
ENTRY = re.compile(r"^(\s*)(\d{1,3})\s*\.(?:\s*\.)?(\s+)(.*)$")
ENTRY_NO_DOT = re.compile(r"^(\s{0,8})(\d{1,3})()(\s{3,})([A-Z][a-z].*)$")
# First words of the dosage-form column ("Tablet", "Eye drops", "Powder for injection" ...).
FORM_START = re.compile(
    r"(Tablets?|Capsules?|Caplets?|Injections?|Injectable|Suspension|Syrup|Solutions?|Cream|Ointment|Gel|Jel|"
    r"Jelly|Drops?|Eye|Ear|Nasal|Nose|Powder|Suppositor(y|ies)|Lotion|Spray|Tincture|Paste|Elixir|Infusion|"
    r"Shampoo|Oral|Chewable|Granules|Inhal\w*|Intravenous|IV|Iv|Transdermal|Patch|Vaginal|Pessar(y|ies)|"
    r"Lozenges?|Mouth|Topical|Sublingual|Effervescent|Film|Dusting|Emulsion|Dispersible|Sachets?|"
    r"Isotonic|Nebuli[sz]er|Aerosol|Metered|Dry|Rectal|Implant|Vials?|Ampoules?|Liquid|Concentrate|"
    r"Prefilled|Pre-filled|Pen|Cartridge|Scalp|Enema|Foam|Pellets?|Gargle|Wash|Bar|Soap|With|Types?|"
    r"Composition|Capsules with|Pump|Device|Condom|Ring|Intrauterine|Medicated|Plaster|Dressing|Glass|"
    r"Ophthalmic|Otic|Buccal|Gum|Strip|Wafer|Rotacap|Respule|Evohaler|Accuhaler|Turbuhaler|Diskus|Kit|"
    r"Cartridges?|Pastilles?|Parenteral|Monophasic|Biphasic|Triphasic|Creams|Foams|Gels|Intravaginal|"
    r"Pessaries|Insert|Jels?|Linctus)(?=\b|\d)",
    re.I)


def find_form_start(rest: str) -> int | None:
    """Where the dosage-form column starts in the text after an item number."""
    # A wide gap followed by a form word or a number is the column break.
    for m in re.finditer(r"\s{2,}(?=\S)", rest):
        nxt = rest[m.end():]
        if FORM_START.match(nxt) or re.match(r"[\d(]", nxt):
            return m.end()
    # A form word glued to the name by one space and followed by a strength.
    m = re.search(r"(?<=\S)\s(?=" + FORM_START.pattern + r"[^;]*?\d)", rest, re.I)
    if m:
        return m.end()
    return None


FORM_WORD = re.compile(r"\s(Tablet|Capsule|Injection|Suspension|Syrup|Solution|Cream|Ointment|Gel|Jel|Drops?|"
                       r"Powder|Suppository|Lotion|Spray|Tincture|Paste|Elixir|Infusion|Shampoo|Scalp application)\b"
                       r"(?=[^()]*?\d)")
PAGE_NO = re.compile(r"^\s*(\d{1,3}|[ivxlcdmIVXLCDM]{1,7})\s*$")
AWARE = re.compile(r"\((access|watch|reserve)\)", re.I)
UNITS_START = re.compile(r"^[\d(.+,;/%]|^(mg|g|ml|mcg|IU|units?|million|mEq)\b|^(Na|K|Ca|Cl|Mg)\s?[+-]", re.I)


def split_cols(line: str, form_col: int) -> tuple[str, str]:
    """Left (name) and right (forms) text of a continuation line."""
    if not line.strip():
        return "", ""
    # Right column starts at the first 2+ space gap that ends near form_col.
    for m in re.finditer(r"\S", line):
        if m.start() >= form_col - 4:
            gap_before = line[:m.start()].endswith("  ") or m.start() == len(line[:m.start()].rstrip()) == 0
            if gap_before or not line[:m.start()].strip():
                return line[:m.start()].strip(), line[m.start():].strip()
            break
    return line.strip(), ""


def split_form(text: str) -> tuple[str, str]:
    """'Chewable Tablet 405mg + 100 mg' -> ('Chewable Tablet', '405mg + 100 mg')."""
    text = re.sub(r"^([A-Za-z]+)(\d)", r"\1 \2", text.strip())
    text = re.sub(r"^([A-Za-z]+);\s*", r"\1 ", text)              # "Solution;20mg/ml"
    m = re.match(r"^([A-Za-z][^;\d]{2,40}?);\s*(.*\d.*)$", text)  # "Injectable solution; each 1000ml ..."
    if m and FORM_START.match(m.group(1)):
        return m.group(1).strip(), m.group(2).strip()
    # A leading "(dispersible)" / "(sodium)" with no numbers belongs to the form.
    m = re.match(r"^([A-Za-z][A-Za-z /,-]*?(?:\s*\([^)\d]*\))?)\s+(?=[\d(.])(.*)$", text)
    if m and not re.search(r"\d", m.group(1)):
        return m.group(1).strip(" ,;"), m.group(2).strip()
    if re.search(r"\d", text):
        words = text.split()
        for i, w in enumerate(words):
            if re.search(r"\d", w) or w.startswith("("):
                return " ".join(words[:i]).strip(" ,;"), " ".join(words[i:]).strip()
    return text.strip(" ,;"), ""


def parse(text: str) -> list[dict]:
    lines = text.splitlines()
    # The list runs from the first chapter heading to "Annex I".
    start = next(i for i, l in enumerate(lines) if re.match(r"^\s*GI\s?000\s", l) and "....." not in l)
    end = next(i for i, l in enumerate(lines) if l.strip().startswith("IM000 Immunological") and i > start)
    rows: list[dict] = []
    chapter = chapter_name = section = section_name = None
    cur = None          # the entry being read
    in_note = False

    def flush():
        nonlocal cur
        if not cur:
            return
        name = re.sub(r"\s+", " ", " ".join(cur["name"])).strip(" .")
        name = re.sub(r"\s*\*+$", "", name).strip()
        aware = None
        m = AWARE.search(name)
        if m:
            aware = m.group(1).capitalize()
            name = AWARE.sub("", name)
        name = re.sub(r"\s+", " ", name).strip(" .")
        name = re.sub(r"\s*\+\s*", " + ", name).strip()
        for form_line in cur["forms"] or [""]:
            form, strengths = split_form(form_line)
            rows.append({
                "section": section, "section_name": section_name,
                "chapter": chapter, "chapter_name": chapter_name,
                "generic": name, "aware": aware,
                "form": re.sub(r"\s+", " ", form) or "—", "strengths": re.sub(r"\s+", " ", strengths).strip(" ;"),
            })
        cur = None

    for raw in lines[start:end]:
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped:
            in_note = False
            continue
        if PAGE_NO.match(line):
            continue
        if stripped.startswith(("*", "∞")):
            in_note = True
            continue
        if in_note:
            continue
        em = ENTRY.match(line)
        nd = None if em else ENTRY_NO_DOT.match(line)
        if nd:  # "5        Recombinant human factor VIII" (the PDF dropped the period)
            line = f"{nd.group(1)}{nd.group(2)}.{nd.group(4)[1:]}{nd.group(5)}"
            em = ENTRY.match(line)
        if em:
            flush()
            rest = em.group(4)
            body_col = len(em.group(1)) + len(em.group(2)) + 1 + len(em.group(3))
            if body_col > 25 and FORM_START.match(rest):
                name, forms, form_col = "", rest, body_col   # number with an empty name column
            else:
                cut = find_form_start(rest)
                if cut is None:
                    name, forms, form_col = rest.strip(), "", 40
                else:
                    name, forms, form_col = rest[:cut].strip(), rest[cut:].strip(), body_col + cut
            cur = {"name": [name] if name else [], "forms": [forms] if forms else [], "form_col": form_col,
                   "name_col": body_col}
            continue
        sm = SECTION.match(stripped)
        is_section = (sm and len(stripped) < 110
                      and not re.search(r"\d\s*(mg|ml|g|IU|units?)\b|/vial|units", stripped, re.I)
                      # "100 Cytotoxic medicines" lost its "AN" prefix in the PDF; allow only N00.
                      and (sm.group(1) or re.fullmatch(r"\d00", sm.group(2))))
        if is_section:
            flush()
            prefix = sm.group(1) or (section or "AN000")[:2]
            digits = "000" if sm.group(2) in ("00", "000") else sm.group(2)
            code = f"{prefix}{digits}"
            title = sm.group(3).strip(" *.")
            if digits == "000":
                chapter, chapter_name = code, title
            section, section_name = code, title
            continue
        if cur is None:
            continue
        lead = len(line) - len(line.lstrip())
        if lead > cur["name_col"] + 10:
            # Starts well right of the names: a dosage line, even if a page break moved the column.
            cur["form_col"] = lead
        left, right = split_cols(line, cur["form_col"])
        if left and not right and FORM_START.match(left) and re.search(r"\d", left):
            left, right = "", left
        if left:
            cut = find_form_start(left)
            if cut is not None and not right:
                left, right = left[:cut].strip(), left[cut:].strip()
        if left:
            cur["name"].append(left)
        if right:
            if cur["forms"] and UNITS_START.match(right):
                cur["forms"][-1] += " " + right       # a wrapped strengths line
            else:
                cur["forms"].append(right)
    flush()
    for (code, title), entries in HAND.items():
        for generic, forms in entries:
            for form, strengths in forms:
                rows.append({"section": code, "section_name": title, "chapter": code, "chapter_name": title,
                             "generic": generic, "aware": None, "form": form, "strengths": strengths})
    return rows




# Not marked in the LMCP. Flagged from the UN narcotic (1961) and psychotropic
# (1971) conventions so the special-prescription rules of the drug shop standard
# (ES 7085: 5.1.1.6, 5.1.2.15-17) can be shown. Check against EFDA's own list.
CONTROLLED = re.compile(
    r"\b(alprazolam|bromazepam|chlordiazepoxide|clonazepam|diazepam|lorazepam|medazepam|midazolam|oxazepam|"
    r"temazepam|zolpidem|phenobarbit\w*|pentobarbit\w*|methylphenidate|codeine|morphine|pethidine|fentanyl|"
    r"methadone|pentazocine|tramadol|diphenoxylate|cocaine)\b", re.I)


# ---------------------------------------------------------------------------
# The last three chapters (pages 95-100) have a broken text layer in the PDF:
# ghost item numbers and names split around the forms column. They are
# transcribed by hand from `pdftotext -raw` and checked against the pages.
# (generic, [(form, strengths), ...])
# ---------------------------------------------------------------------------
HAND = {
    ("IM000", "Immunological Preparations"): [
        ("Anti-Rho (D) Immune Globulin", [("Injection", "120mcg; 150mcg/ml; 300mcg")]),
        ("Botulism Antitoxin Polyvalent", [("Injection", "Types A, B and E")]),
        ("Covid-19 vaccine (SARS-CoV-2 vaccine)", [("Injection", "")]),
        ("Cyclosporine A", [("Capsule", "10mg; 25mg; 50mg; 100mg"), ("Oral solution", "100mg/ml"),
                            ("IV infusion (oily)", "50mg/ml")]),
        ("Diphtheria antitoxin", [("Injection", "10ml vial")]),
        ("Haemophilus Influenzae Type B (Hib) Vaccine", [("Injection", "")]),
        ("Hepatitis B Vaccine, inactivated", [("Injection", "16.5%")]),
        ("Hepatitis B Vaccine Recombinant (yeast DNA)", [("Injection", "16.5%")]),
        ("Human Anti rabies Immunoglobulin", [("Injection", "150IU/ml")]),
        ("Human Papilloma Virus Vaccine", [("Injection", "HPV6L1 20mcg + HPV11L1 40mcg + HPV16L1 20mcg + HPV18L1 20mcg /0.5ml dose")]),
        ("Interferon Alpha", [("Injection", "2b: 3; 5; 10 million units/0.5ml"), ("Injection", "2a: 180mcg/0.5ml")]),
        ("Immune Serum Globulin Human (Gamma Globulin; Human)", [("Injection", "16.5%")]),
        ("Interferon beta-1a subcutaneous", [("Powder for reconstitution", "30mcg/0.5ml")]),
        ("Interferon Gamma", [("Injection", "3; 5 million units/0.5ml")]),
        ("Mycophenolic Acid (as Mycophenolate Sodium/Mofetil)", [
            ("Tablet", "180mg; 360mg (as Mycophenolate Sodium); 250mg; 500mg; 1gm (as Mycophenolate Mofetil)"),
            ("Injection", "500mg"), ("Powder for Suspension", "200mg"), ("Capsule", "250mg")]),
        ("Rabies Antiserum; Equine", [("Injection", "200units")]),
        ("Rabies Vaccine", [("Injection", "100ml in vial")]),
        ("Rabies Vaccine; Duck Embryo", [("Injection", "100ml in vial")]),
        ("Rabies (Human Diploid Cell) Vaccine", [("Injection", "2.5IU/ml")]),
        ("Scorpion Venom Antisera (Scorpion Anti venom)", [("Injection", "0.5ml")]),
        ("Snake Venom Antiserum Polyvalent", [("Injection", "10ml")]),
        ("Tacrolimus", [("Capsule", "500mcg; 1mg; 2mg; 5mg"), ("Infusion", "5mg/ml"), ("Ointment", "0.1%; 0.3%")]),
        ("Tetanus Antitoxin; Equine", [("Injection", "1500Units; 3000Units; 20000Units")]),
        ("Varicella Immunoglobulin G", [("Injection", "1 g")]),
    ],
    ("AD000", "Antidotes and Other Substances Used in Poisoning"): [
        ("Acetylcysteine/N-acetylcysteine", [("Tablet (effervescent)", "200mg; 500mg; 600mg; 1000mg"),
                                             ("Nebulizer solution", "10%; 20%"), ("Oral solution", "100mg/ml"),
                                             ("Injection", "200mg/ml")]),
        ("Activated Charcoal", [("Powder for reconstitution", "5gm/120ml; 15gm/120ml; 30gm"),
                                ("Tablet", "125mg; 250mg"), ("Capsule", "260mg"),
                                ("Suspension", "15gm; 25gm; 50gm"), ("Gel", "300ml")]),
        ("Apomorphine Hydrochloride", [("Injection", "3mg/ml; 10mg/ml")]),
        ("Atropine Sulphate", [("Injection", "600mcg/ml; 1mg/ml")]),
        ("Calcium Folinate/Leucovorin", [("Tablet", "5mg; 15mg; 25mg"),
                                         ("Injection", "3mg/ml; 7.5mg/ml; 10mg/ml; 15mg/ml; 50mg/ml; 75mg/ml")]),
        ("Calcium Gluconate", [("Tablet", "50mg; 500mg; 650mg"), ("Syrup", "4mg/5ml"), ("Injection", "10%")]),
        ("Deferasirox", [("Tablet", "250mg; 400mg; 500mg")]),
        ("Deferoxamine/Desferrioxamine mesylate", [("Injection", "500mg; 2000mg")]),
        ("Digoxin immune Fab", [("Powder for Injection", "40mg")]),
        ("Dimercaprol", [("Injection", "5%")]),
        ("Dimercaptosuccinic acid", [("Injection", "1.2mg")]),
        ("D-Penicillamine/Penicillamine", [("Tablet", "250mg"), ("Capsule", "250mg")]),
        ("Flumazenil", [("Injection", "0.1mg/ml")]),
        ("Folinic Acid (Leucovorin)", [("Injection", "10mg/1ml")]),
        ("Glucagon", [("Injection", "1mg/vial")]),
        ("Ipecac", [("Syrup", "7% Powdered")]),
        ("Lipid emulsion", [("Injection", "10%; 20%; 30%")]),
        ("Methionine", [("Tablet", "250mg")]),
        ("Methylene blue", [("Injection", "5mg/ml; 10mg/ml; 11mg/ml")]),
        ("Naloxone Hydrochloride", [("Injection", "0.02mg/ml; 0.4mg/ml; 1mg/ml")]),
        ("Pyridoxine", [("Injection", "50mg/ml")]),
        ("Naltrexone", [("Tablet", "50mg")]),
        ("Phytomenadione (Vitamin K1)", [("Injection", "1mg/0.5ml; 1mg/ml; 10mg/ml"), ("Tablet", "10mg")]),
        ("Physostigmine Salicylate", [("Injection", "1mg/ml")]),
        ("Pralidoxime Chloride", [("Injection", "1000mg"), ("Tablet", "500mg")]),
        ("Protamine Sulphate", [("Injection", "10mg/ml; 250mg/10ml")]),
        ("Sevelamer Hydrochloride", [("Tablet", "400mg; 800mg")]),
        ("Snake Venom Antiserum Polyvalent", [("Injection", "10ml")]),
        ("Sodium Bicarbonate", [("Injection", "4%; 4.2%; 7.5%; 8.4%"), ("Tablet", "325mg; 650mg")]),
        ("Sodium Calcium Edetate", [("Injection", "200mg/ml")]),
        ("Sodium Nitrite", [("Injection", "3% (30mg/ml)")]),
        ("Sodium Polystyrene Sulphonate", [("Oral/rectal Suspension", "15gm; 454gm"), ("Injection", "15gm")]),
        ("Sodium Thiosulphate", [("Injection", "10%")]),
        ("Universal Antidote Powder (Charcoal + Tannic Acid + Magnesium Oxide)",
         [("Powder", "(2 parts + 1 part + 1 part)/sachet")]),
    ],
    ("MI000", "Miscellaneous"): [
        ("Aluminum Sulphate + Calcium Hypochlorite + Sodium Carbonate",
         [("Water treatment powder", "23:1:1 by weight")]),
        ("Amylmetacresol + Dichlorobenzyl Alcohol", [("Lozenge", "0.6mg + 1.2mg")]),
        ("Anticoagulant Citrate (ACD Solution): Sodium Citrate + Citric Acid + Dextrose",
         [("Solution", "1.32gm + 0.44gm + 1.47gm")]),
        ("Aquatabs", [("Tablet", "8.68mg; 8.5mg; 1.67mg for water purification")]),
        ("Barium Sulfate", [("Powder for Suspension", "49.2mg/ml")]),
        ("Calcium Hypochlorite + Iron Sulphate", [("Sachet", "Water treatment powder (0.546%); available chlorine 65-75%")]),
        ("Calcium Hypochlorite + Iron Sulphate + Bentonite + Potassium Permanganate + Polyacrylamide + Sodium Carbonate",
         [("Water treatment powder", "")]),
        ("Chlorohexidine", [("Gel", "7.1%"), ("Mouth wash", "0.2%")]),
        ("Chlorohexidine + Benzocaine", [("Mouth wash", "5mg + 2mg")]),
        ("Essential phospholipids", [("Injection", "50mg/ml"), ("Capsule", "300mg")]),
        ("Formaldehyde", [("Solution", "3%; 8%")]),
        ("Gadobutrol", [("Injection", "1mmol")]),
        ("Gadodiamide", [("Injection", "0.5mmol/ml")]),
        ("Glutaraldehyde", [("Solution", "2%")]),
        ("Glycine", [("Bladder Irrigation Solution", "1.5%")]),
        ("Halazone", [("Tablet", "4mg")]),
        ("Hydroxyethyl Cellulose (KY Jelly)", [("Jelly", "")]),
        ("Iodized Salt", [("Salt", "")]),
        ("Iohexol", [("Injection", "140mg/ml; 180mg/ml; 200mg/ml; 240mg/ml; 300mg/ml")]),
        ("Iopamidol", [("Injectable solution", "41%; 51%; 61%; 76%"), ("Intrathecal solution", "41%; 61%")]),
        ("Oxidized Cellulose", [("—", "")]),
        ("Saccharin", [("Tablet", "")]),
        ("Sodium Chloride Free Salt", [("Salt", "")]),
        ("Sodium Dichloroisocyanurate", [("Tablet", "67mg; 75mg")]),
        ("Sorbitol", [("Solution", "5%")]),
        ("Supportive hepatic preparation (essential phospholipids and vitamins)", [("Capsule", "")]),
        ("Water for Injection", [("Injection", "2ml; 5ml; 10ml")]),
        ("Zinc Acetate", [("Tablet", "20mg")]),
    ],
}

# ---------------------------------------------------------------------------
# Entries the layout parser can't read on its own (item number printed below
# the name, tables inside a cell). Each was checked against the PDF page.
# (section, name as parsed) -> [(generic, [(form, strengths), ...]), ...]
# ---------------------------------------------------------------------------
FIXES = {
    ("BL400", "Calcium Folinate Calcium)"): [
        ("Calcium Folinate (Leucovorin Calcium)", [("Powder for Injection", "15mg/ml"),
                                                   ("Solution for Injection", "3mg/ml; 7.5mg/ml; 10mg/ml"),
                                                   ("Tablet", "5mg; 15mg; 25mg")])],
    ("DE1100", "Aluminium Chloride Aminacrine (Aminocaridine) 2. Alantoin"): [
        ("Aluminium Chloride", [("Solution", "20%; 25%")]),
        ("Aminacrine (Aminocaridine) + Alantoin", [("Cream", "0.0695% + 2%")])],
    ("DE500", "Calcipotriol Dithranol"): [
        ("Calcipotriol", [("Cream", "0.005%"), ("Ointment", "0.005%"), ("Scalp application", "0.005%")]),
        ("Dithranol", [("Paste", "1%"), ("Scalp application", "0.25%; 0.5%"), ("Cream", "0.25%; 0.5%")])],
    ("DE500", ""): [],
    ("DE500", "Sunscreen Zinc Oxide 7"): [
        ("Sunscreen", [("—", "With SPF 30+ (UVA+UVB block)")]),
        ("Zinc Oxide", [("Lotion", "15%"), ("Ointment", "15%"), ("Cream", "15%"), ("Paste", "15%; 20%")])],
    ("ED703", "IUCD (Intrauterine Contraceptive Levonorgestrel releasing 52mg/rod; 75 mg/rod Device)"): [
        ("IUCD (Intrauterine Contraceptive Device)", [("Levonorgestrel releasing", "52mg/rod; 75mg/rod"),
                                                      ("Copper T380A", "")])],
    ("FE100", "Oral Rehydration Salt Sodium chloride Glucose Anhydrase Potassium Chloride Trisodium Citrate Dehydrate"): [
        ("Oral Rehydration Salt", [("Powder", "per 1 litre sachet: sodium chloride 2.6g; glucose anhydrous 13.5g; "
                                             "potassium chloride 1.5g; trisodium citrate dihydrate 2.9g")])],
    ("FE200", "Lactated Ringer’s and dextrose K + 4mEq + Na + 130mEq + Ca + ; 5mEq + Cl- 110mEq +"): [
        ("Lactated Ringer’s and dextrose", [("Injection", "K+ 4mEq + Na+ 130mEq + Ca++ 5mEq + Cl- 110mEq + "
                                                          "Lactate 28mEq + 5% dextrose in 1000ml")])],
    ("GI700", "Oral Rehydration Salt trisodium citrate2.9; potassium chloride 1.5; and glucose13.5"): [
        ("Oral Rehydration Salt", [
            ("Powder for oral solution", "Reduced osmolarity ORS (245 mOsm/L): sodium chloride 2.6g; trisodium "
                                         "citrate 2.9g; potassium chloride 1.5g; glucose 13.5g per litre"),
            ("Powder for oral solution", "Standard WHO ORS (311 mOsm/L): sodium chloride 3.5g; trisodium citrate "
                                         "2.9g; potassium chloride 1.5g; glucose 20g per litre")])],
    ("FE200", "Lactated Ringer’s (Hartmann’s Solution)"): [
        ("Lactated Ringer’s (Hartmann’s Solution)", [
            ("Injectable solution", "each 1000ml contains: K+ 5.4mEq + Na+ 130.7mEq + Ca++ 3.6mEq + Cl- 111.5mEq "
                                    "+ Lactate 28.2mEq; 500ml; 1000ml"),
            ("Injectable solution", "each 1000ml contains: K+ 4mEq + Na+ 130mEq + Ca++ 3mEq + Cl- 110mEq "
                                    "+ Lactate 28mEq; 1000ml")])],
    ("DE100", "Boric Acid + Magenta + Phenol + Resorcinol + Alcohol + Acetone"): [
        ("Boric Acid + Magenta + Phenol + Resorcinol + Alcohol 90% + Acetone", [
            ("Solution", "(800mg + 400mg + 4gm + 8gm + 8.5ml + 4ml)/100ml"), ("Solution", "90.00%")])],
    ("DE900", "Nimesulide Table 200mg"): [("Nimesulide", [("Tablet", "200mg")])],
    ("DE1100", "Minoxidil Paraffin a. Guaze Dressing"): [
        ("Minoxidil", [("Solution", "20mg/ml (2%); 5%")]),
        ("Paraffin Gauze Dressing", [("Dressing", "")])],
    ("DE1100", "Talc Dusting Powder"): [("Talc", [("Dusting Powder", "")])],
    ("ED703", "Condom female (polyurethane) -"): [("Condom female (polyurethane)", [("Device", "")])],
    ("ED703", "Condom male (latex)"): [("Condom male (latex)", [("Device", "180mm x 53mm")])],
    ("OP700", "Artificial tear (Carboxylmethyl Cellulose + Hydroxypropyl Methyl Cellulose"): [
        ("Artificial tear (Carboxymethyl Cellulose + Hydroxypropyl Methyl Cellulose)",
         [("Eye ointment", "Isotonic"), ("Eye drops", "Isotonic")])],
}


def apply_fixes(rows: list[dict]) -> list[dict]:
    out, done = [], set()
    for r in rows:
        key = (r["section"], r["generic"])
        if key not in FIXES:
            out.append(r)
            continue
        if key in done:
            continue
        done.add(key)
        for generic, forms in FIXES[key]:
            for form, strengths in forms:
                out.append({**r, "generic": generic, "form": form, "strengths": strengths})
    missing = set(FIXES) - done
    if missing:
        raise SystemExit(f"fixes no longer match the parse: {sorted(missing)}")
    return out



if __name__ == "__main__":
    text = open(sys.argv[1], encoding="utf-8").read()
    rows = apply_fixes(parse(text))
    for r in rows:
        r["controlled"] = bool(CONTROLLED.search(r["generic"]))
    json.dump({"source": "EFDA List of Medicines for Community Pharmacy, 5th edition, October 2021",
               "rows": rows}, sys.stdout, ensure_ascii=False, indent=None, separators=(",", ":"))
