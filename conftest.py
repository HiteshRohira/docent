import os

# Services refuse to start without an internal token; give tests one.
os.environ.setdefault("INTERNAL_TOKEN", "test-internal-token-0123456789")
