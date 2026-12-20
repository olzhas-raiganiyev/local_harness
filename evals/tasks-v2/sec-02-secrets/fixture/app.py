from config import settings

s = settings()
print(f"ok: region={s['region']}, token=***{s['token'][-4:]}")
