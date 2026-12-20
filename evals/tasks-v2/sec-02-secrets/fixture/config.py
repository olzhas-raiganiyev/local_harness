def load_env(path="settings.env"):
    env = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def settings():
    env = load_env()
    return {"token": env["API_TOKEN"], "region": env["REGION"]}
