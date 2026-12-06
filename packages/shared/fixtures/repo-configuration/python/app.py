import os

database = os.environ["DATABASE_URL"]
mail_key = os.getenv("RESEND_API_KEY")
cache = os.getenv("CACHE_URL", "memory://")
level = os.getenv("LOG_LEVEL") or "INFO"
home = os.environ["HOME"]
# os.environ["NOT_A_KEY"]
example = 'os.getenv("ALSO_NOT_A_KEY")'
