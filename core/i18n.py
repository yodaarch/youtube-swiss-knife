import json
from pathlib import Path

class Translator:
    def __init__(self, locale_dir: str | Path, language="en"):
        self.locale_dir=Path(locale_dir); self.language=language; self._cache={}
    def t(self, key: str) -> str:
        if self.language not in self._cache:
            try: self._cache[self.language]=json.loads((self.locale_dir/f"{self.language}.json").read_text(encoding="utf-8"))
            except (OSError, ValueError): self._cache[self.language]={}
        return self._cache[self.language].get(key, key)
