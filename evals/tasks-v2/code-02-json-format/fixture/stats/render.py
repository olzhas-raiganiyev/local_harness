def render_text(stats: dict) -> str:
    return "\n".join(f"{k}: {v}" for k, v in stats.items())
