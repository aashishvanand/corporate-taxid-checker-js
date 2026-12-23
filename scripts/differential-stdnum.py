#!/usr/bin/env python3
"""
Differential test comparing corporate-taxid-checker-js (built `lib/offline.js`)
against python-stdnum as an external test oracle (LGPL — dev/CI only, no code copied).

Prerequisites:
  - npm run build:entries
  - pip install python-stdnum (e.g. in a CI runner or temporary virtualenv)

Exit code 0 if every probe agrees (or is listed in ALLOWLIST), 1 otherwise.
"""
import importlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# (country_code, matched_type, stdnum_module, valid_sample, extra_kwargs, strip_mode)
# strip_mode:
#   'eu'   -> retry without leading 2-char country prefix if stdnum expects domestic form
#   'hu8'  -> compare first 8 digits against stdnum.hu.anum (which validates the 8-digit core only)
#   None   -> pass verbatim
CASES = [
    ('AR', 'ar_cuit', 'stdnum.ar.cuit', '20-26756539-3', {}, None),
    ('AT', 'at_abn', 'stdnum.at.uid', 'ATU12345675', {}, 'eu'),
    ('AU', 'au_abn', 'stdnum.au.abn', '33102417032', {}, None),
    ('BE', 'be_vat', 'stdnum.be.vat', 'BE0477472701', {}, 'eu'),
    ('BG', 'bg_vat', 'stdnum.bg.vat', 'BG175074752', {}, 'eu'),
    ('BR', 'br_cnpj', 'stdnum.br.cnpj', '11.222.333/0001-81', {}, None),
    ('BR', 'br_cpf', 'stdnum.br.cpf', '123.456.789-09', {}, None),
    ('BY', 'by_vat', 'stdnum.by.unp', '100000007', {}, None),
    ('CA', 'ca_bn', 'stdnum.ca.bn', '123456782', {}, None),
    ('CH', 'ch_vat', 'stdnum.ch.vat', 'CHE-100.155.212 MWST', {}, None),
    ('CL', 'cl_rut', 'stdnum.cl.rut', '12.345.678-5', {}, None),
    ('CO', 'co_nit', 'stdnum.co.nit', '213.123.432-1', {}, None),
    ('CY', 'cy_vat', 'stdnum.cy.vat', 'CY10259033P', {}, 'eu'),
    ('CZ', 'cz_dic', 'stdnum.cz.dic', 'CZ25123891', {}, 'eu'),
    ('DE', 'de_vat', 'stdnum.de.vat', 'DE136695976', {}, 'eu'),
    ('DK', 'dk_cvr', 'stdnum.dk.cvr', 'DK86397250', {}, 'eu'),
    ('DO', 'do_rnc', 'stdnum.do.rnc', '101850043', {}, None),
    ('EE', 'ee_vat', 'stdnum.ee.kmkr', 'EE100594102', {}, 'eu'),
    ('ES', 'es_cif', 'stdnum.es.cif', 'A28015865', {}, None),
    ('ES', 'es_vat', 'stdnum.es.nif', 'ESB64717838', {}, 'eu'),
    ('FI', 'fi_alv', 'stdnum.fi.alv', 'FI20774740', {}, 'eu'),
    ('FR', 'fr_vat', 'stdnum.fr.tva', 'FR23334175221', {}, 'eu'),
    ('GB', 'gb_vat', 'stdnum.gb.vat', '123456782', {}, None),
    ('GR', 'gr_vat', 'stdnum.gr.vat', 'EL094014201', {}, 'eu'),
    ('GT', 'gt_nit', 'stdnum.gt.nit', '576937-K', {}, None),
    ('HR', 'hr_oib', 'stdnum.hr.oib', '55555555551', {}, 'eu'),
    ('HU', 'hu_anum', 'stdnum.hu.anum', '12345676-1-23', {}, 'hu8'),
    ('ID', 'id_npwp', 'stdnum.id.npwp', '01.234.567.4-123.456', {}, None),
    ('IE', 'ie_vat', 'stdnum.ie.vat', 'IE1234567T', {}, 'eu'),
    ('IN', 'in_gst', 'stdnum.in_.gstin', '36AAGCG6803L1ZD', {}, None),
    ('IS', 'is_kt', 'stdnum.is_.kennitala', '450401-3150', {}, None),
    ('IT', 'it_iva', 'stdnum.it.iva', 'IT00743110157', {}, 'eu'),
    ('IT', 'it_cf', 'stdnum.it.codicefiscale', 'RSSMRA85T10A562S', {}, None),
    ('JP', 'jp_cn', 'stdnum.jp.cn', '5835678256246', {}, None),
    ('KR', 'kr_brn', 'stdnum.kr.brn', '116-82-00276', {}, None),
    ('LT', 'lt_pvm', 'stdnum.lt.pvm', 'LT119511515', {}, 'eu'),
    ('LU', 'lu_tva', 'stdnum.lu.tva', 'LU26375245', {}, 'eu'),
    ('LV', 'lv_pvn', 'stdnum.lv.pvn', 'LV40003521600', {}, 'eu'),
    ('MD', 'md_idno', 'stdnum.md.idno', '1008600038413', {}, None),
    ('ME', 'me_pib', 'stdnum.me.pib', '02010534', {}, None),
    ('MK', 'mk_edb', 'stdnum.mk.edb', '4030000375870', {}, None),
    ('MT', 'mt_vat', 'stdnum.mt.vat', 'MT12894031', {}, 'eu'),
    ('MX', 'mx_rfc', 'stdnum.mx.rfc', 'MXA010203AB6', {'validate_check_digits': True}, None),
    ('NL', 'nl_btw', 'stdnum.nl.btw', 'NL004495445B01', {}, 'eu'),
    ('NO', 'no_mva', 'stdnum.no.mva', '974760673MVA', {}, None),
    ('NZ', 'nz_ird', 'stdnum.nz.ird', '49-091-850', {}, None),
    ('PE', 'pe_ruc', 'stdnum.pe.ruc', '20100047218', {}, None),
    ('PL', 'pl_nip', 'stdnum.pl.nip', 'PL7740001454', {}, 'eu'),
    ('PT', 'pt_nif', 'stdnum.pt.nif', 'PT123456789', {}, 'eu'),
    ('PY', 'py_ruc', 'stdnum.py.ruc', '12345678-9', {}, None),
    ('RO', 'ro_cif', 'stdnum.ro.cf', 'RO16109528', {}, 'eu'),
    ('RS', 'rs_pib', 'stdnum.rs.pib', '101134702', {}, None),
    ('RU', 'ru_inn', 'stdnum.ru.inn', '7707083893', {}, None),
    ('SE', 'se_vat', 'stdnum.se.vat', 'SE556016068001', {}, 'eu'),
    ('SG', 'sg_uen', 'stdnum.sg.uen', '200817984R', {}, None),
    ('SI', 'si_ddv', 'stdnum.si.ddv', 'SI50223054', {}, 'eu'),
    ('SK', 'sk_dph', 'stdnum.sk.dph', 'SK2022749619', {}, 'eu'),
    ('SV', 'sv_nit', 'stdnum.sv.nit', '0614-310506-103-7', {}, None),
    ('TH', 'th_tin', 'stdnum.th.tin', '0105541000431', {}, None),
    ('TR', 'tr_vkn', 'stdnum.tr.vkn', '4300537632', {}, None),
    ('TW', 'tw_ubn', 'stdnum.tw.ubn', '04595257', {}, None),
    ('UA', 'ua_edrpou', 'stdnum.ua.edrpou', '32855961', {}, None),
    ('UY', 'uy_rut', 'stdnum.uy.rut', '211406340011', {}, None),
    ('VE', 've_rif', 'stdnum.ve.rif', 'J-00006372-9', {}, None),
    ('VN', 'vn_mst', 'stdnum.vn.mst', '0101916423', {}, None),
    ('ZA', 'za_tin', 'stdnum.za.tin', '9123456783', {}, None),
]

# Documented differences where python-stdnum and corporate-taxid-checker-js intentionally diverge.
ALLOWLIST = {
    ('IT', 'it_cf'): 'it_cf is regex-only (checksum: false) in src/data.json; python-stdnum checks the control character.',
    ('KR', 'kr_brn'): 'python-stdnum.kr.brn does not enforce the check digit; corporate-taxid-checker-js does.',
}


def mutate_char(s: str, idx: int) -> str:
    c = s[idx]
    if c.isdigit():
        return s[:idx] + str((int(c) + 1) % 10) + s[idx + 1:]
    if 'A' <= c <= 'Z':
        return s[:idx] + ('A' if c == 'Z' else chr(ord(c) + 1)) + s[idx + 1:]
    return s


def build_variants(cc: str, sample: str, strip_mode: str | None) -> list[str]:
    # Mutate every non-prefix alphanumeric position once to catch weight/position bugs.
    start = 2 if (strip_mode == 'eu' and sample[:2].isalpha()) else 0
    if sample.startswith('CHE-'):
        start = 4
    variants = [sample]
    for i in range(start, len(sample)):
        if sample[i].isalnum():
            # Skip non-digit trailing suffix letters (e.g. MWST, MVA, B01)
            if cc in ('CH', 'NO') and sample[i].isalpha():
                continue
            variants.append(mutate_char(sample, i))
    return list(dict.fromkeys(variants))


def check_stdnum(mod, cc: str, value: str, kwargs: dict, strip_mode: str | None) -> bool:
    if strip_mode == 'hu8':
        return bool(mod.is_valid(value[:8], **kwargs))
    if mod.is_valid(value, **kwargs):
        return True
    if strip_mode == 'eu' and len(value) > 2 and value[:2].isalpha():
        return bool(mod.is_valid(value[2:], **kwargs))
    return False


def main() -> int:
    offline_entry = ROOT / 'lib' / 'offline.js'
    if not offline_entry.exists():
        print('ERROR: lib/offline.js not found. Run `npm run build:entries` first.', file=sys.stderr)
        return 2

    try:
        importlib.import_module('stdnum')
    except ImportError:
        print('ERROR: python-stdnum is not installed. Run `pip install python-stdnum` first.', file=sys.stderr)
        return 2

    probes = []
    for cc, tid, modname, sample, kwargs, strip_mode in CASES:
        # modname only ever comes from the hardcoded CASES table above.
        mod = importlib.import_module(modname)  # nosemgrep
        for v in build_variants(cc, sample, strip_mode):
            py_ok = check_stdnum(mod, cc, v, kwargs, strip_mode)
            probes.append({
                'cc': cc,
                'type': tid,
                'mod': modname,
                'value': v,
                'py': py_ok,
            })

    js_script = (
        "const { validateTaxIdOffline } = require('./lib/offline.js');"
        "const probes = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "const out = probes.map(p => {"
        "  const r = validateTaxIdOffline(p.cc, p.value);"
        "  return { ...p, js: typeof r === 'object' && r.isValid, jsType: typeof r === 'object' ? r.matchedType : null };"
        "});"
        "console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(
        ['node', '-e', js_script],
        cwd=ROOT,
        input=json.dumps(probes),
        text=True,
        stdout=subprocess.PIPE,  # stderr stays visible so Node errors show up in CI logs
        check=True,
    )
    results = json.loads(proc.stdout)

    unexpected = []
    allowlisted = 0
    for r in results:
        if r['py'] != r['js']:
            key = (r['cc'], r['type'])
            if key in ALLOWLIST:
                allowlisted += 1
            else:
                unexpected.append(r)

    print(
        f'Differential test complete: {len(results)} probes across {len(CASES)} ID types '
        f'({allowlisted} allowlisted differences, {len(unexpected)} unexpected).'
    )

    if unexpected:
        print('\nUnexpected disagreements:', file=sys.stderr)
        for r in unexpected:
            print(
                f"  {r['cc']} {r['type']} ({r['mod']}): {r['value']!r} -> "
                f"stdnum={r['py']} js={r['js']} (jsType={r['jsType']})",
                file=sys.stderr,
            )
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
