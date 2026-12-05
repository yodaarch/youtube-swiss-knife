import re
import statistics

STOPWORDS={"the","and","for","with","that","this","from","your","have","what","how","why","who","are","was","not","but","you","all","can","les","des","une","pour","dans","que","qui","sur","pas","plus","avec","est","son","ses","aux","par","tout","mais","comme","nous","vous"}
def summarize(items):
    views=[int(i.views) for i in items if i.views is not None]; durations=[int(i.duration) for i in items if i.duration is not None]
    words={}
    for item in items:
        for word in re.findall(r"[\wÀ-ÿ']+",item.title.lower()):
            if len(word)>2 and word not in STOPWORDS: words[word]=words.get(word,0)+1
    return {"count":len(items),"total_views":sum(views),"average_views":statistics.mean(views) if views else None,"median_views":statistics.median(views) if views else None,"total_watch_seconds":sum(durations),"average_duration":statistics.mean(durations) if durations else None,"top_keywords":sorted(words.items(),key=lambda x:(-x[1],x[0]))[:15]}
