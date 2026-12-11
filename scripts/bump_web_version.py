"""Atualiza a versão de cache dos arquivos da versão web (docs/).

O GitHub Pages deixa o navegador guardar JS/CSS por até 10 minutos. Sem versão no
endereço, o navegador pode misturar HTML novo com JavaScript antigo. Rode este
script antes de cada commit que altere docs/:

    python scripts/bump_web_version.py
"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import re
import sys

DOCS = Path(__file__).resolve().parent.parent / "docs"
# Imports relativos de módulos locais e referências no HTML (com ou sem ?v= anterior).
LOCAL_REF = re.compile(r"""(["'](?:\./|\.\./|js/|css/)[\w/.-]+?\.(?:js|mjs|css))(?:\?v=[\w.-]+)?(["'])""")


def bump(version: str) -> list[Path]:
    changed = []
    files = [DOCS / "index.html", *sorted((DOCS / "js").glob("*.js"))]
    for path in files:
        text = path.read_text(encoding="utf-8")
        new = LOCAL_REF.sub(lambda m: f"{m.group(1)}?v={version}{m.group(2)}", text)
        new = re.sub(r'(<meta name="build" content=")[^"]*(")', rf"\g<1>{version}\g<2>", new)
        if new != text:
            path.write_text(new, encoding="utf-8")
            changed.append(path)
    return changed


if __name__ == "__main__":
    ver = sys.argv[1] if len(sys.argv) > 1 else datetime.now(timezone.utc).strftime("%Y%m%d%H%M")
    for p in bump(ver):
        print(f"{p.relative_to(DOCS.parent)} -> v={ver}")
