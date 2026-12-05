import csv
import json
from pathlib import Path

FIELDS=("index","video_id","title","url","channel","views","likes","duration","upload_date","filesize_approx","media_type")
def _md_cell(value) -> str:
    return str(value if value is not None else "").replace("|", r"\|").replace("\n", " ").replace("\r", "")


def export_items(items, destination: str | Path, fmt: str="csv", include_titles: bool=True):
    path=Path(destination); rows=[{k:getattr(item,k,None) for k in FIELDS} for item in items]; fmt=fmt.lower()
    if fmt=="json": path.write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding="utf-8")
    elif fmt in {"txt","md","markdown"}:
        if fmt=="txt":
            content="\n".join(f"{r['title']}\t{r['url']}" if include_titles else str(r["url"] or "") for r in rows)
        else:
            content="| Title | Channel | Views | URL |\n|---|---|---:|---|\n"+"\n".join(
                f"| {_md_cell(r['title'])} | {_md_cell(r['channel'])} | {'' if r['views'] is None else r['views']} | {_md_cell(r['url'])} |"
                for r in rows
            )
        path.write_text(content+"\n",encoding="utf-8")
    else:
        with path.open("w",newline="",encoding="utf-8-sig") as f:
            writer=csv.DictWriter(f,fieldnames=FIELDS); writer.writeheader(); writer.writerows(rows)
    return path

def export_comments(comments,destination: str | Path,fmt="csv"):
    path=Path(destination); rows=[]
    for c in comments:
        rows.append({"author":c.get("author") or c.get("author_id") or "","text":c.get("text") or "","likes":c.get("like_count"),"timestamp":c.get("timestamp"),"replies":c.get("reply_count"),"id":c.get("id")})
    if fmt.lower()=="json":path.write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding="utf-8")
    else:
        with path.open("w",newline="",encoding="utf-8-sig") as stream:
            writer=csv.DictWriter(stream,fieldnames=("author","text","likes","timestamp","replies","id")); writer.writeheader(); writer.writerows(rows)
    return path
