import logging
import sys


def configure_logging(level: str = "INFO") -> None:
    logging.basicConfig(
        level=level.upper(),
        stream=sys.stdout,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        force=True,
    )
    # The Azure SDKs log every HTTP request at INFO, which drowns out our own logs.
    logging.getLogger("azure").setLevel(logging.WARNING)
