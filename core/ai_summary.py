"""Optional transcript summarization through Gemini or a local Ollama server."""
import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

def summarize_transcript(transcript: str, provider: str, *, api_key="", model="gemini-3.8-flash", ollama_url="http://localhost:11434", ollama_model="llama3.2", timeout=90) -> str:
    text=(transcript or "").strip()
    if not text: raise ValueError("There is no transcript text to summarize.")
    prompt="Summarize this video transcript. Give a short overview, key points, and any important names or dates.\n\n"+text[:120_000]
    provider=(provider or "none").lower()
    if provider=="gemini":
        if not api_key.strip():raise ValueError("Add a Gemini API key in Settings before requesting a summary.")
        url="https://generativelanguage.googleapis.com/v1beta/interactions"
        body={"model":model or "gemini-3.8-flash","input":prompt}
        request=Request(url,data=json.dumps(body).encode(),headers={"Content-Type":"application/json","x-goog-api-key":api_key.strip()},method="POST")
        try:
            with urlopen(request,timeout=timeout) as response: payload=json.loads(response.read().decode("utf-8"))
        except HTTPError as exc: raise RuntimeError(f"Gemini request failed (HTTP {exc.code}). Check the key, model, and API access.") from None
        except (URLError,TimeoutError) as exc: raise RuntimeError(f"Could not reach Gemini: {exc}") from None
        output=payload.get("output_text")
        if not output:
            steps=payload.get("steps",[])
            model_steps=[s for s in steps if s.get("type")=="model_output"] or steps
            output="\n".join(part.get("text","") for step in model_steps for part in step.get("content",[]) if part.get("type")=="text")
        if not output:raise RuntimeError("Gemini returned no summary text.")
        return output.strip()
    if provider=="ollama":
        base=(ollama_url or "http://localhost:11434").rstrip("/")
        body={"model":ollama_model or "llama3.2","messages":[{"role":"user","content":prompt}],"stream":False}
        request=Request(base+"/api/chat",data=json.dumps(body).encode(),headers={"Content-Type":"application/json"},method="POST")
        try:
            with urlopen(request,timeout=timeout) as response: payload=json.loads(response.read().decode("utf-8"))
        except HTTPError as exc: raise RuntimeError(f"Ollama request failed (HTTP {exc.code}). Check that the server and model are available.") from None
        except (URLError,TimeoutError) as exc: raise RuntimeError(f"Could not reach Ollama at {base}: {exc}") from None
        output=(payload.get("message") or {}).get("content","")
        if not output:raise RuntimeError("Ollama returned no summary text.")
        return output.strip()
    raise ValueError("Choose Gemini or Ollama in Settings before requesting a summary.")
