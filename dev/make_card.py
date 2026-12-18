"""Render docs/card.png (1200 x 630, for link previews and the portfolio) from dev/card.html.

Run dev/e2e.py --shots first: the card uses two of its phone screenshots.

    python dev/make_card.py
"""
import os
import sys
import time

from cdp import ROOT, Browser, serve


def main():
    for name in ("tuner-guitar.png", "tuner-violin-dark.png"):
        if not os.path.exists(os.path.join(ROOT, "docs", "screenshots", name)):
            sys.exit(f"docs/screenshots/{name} is missing: run python dev/e2e.py --shots first")
    server, base = serve()
    try:
        with Browser() as b:
            p = b.page()
            p.viewport(1200, 630, mobile=False, scale=1, dark=True)
            p.goto(f"{base}/dev/card.html")
            p.wait_for("[...document.images].every((i) => i.complete && i.naturalWidth > 0)", timeout=10)
            time.sleep(0.3)
            out = os.path.join(ROOT, "docs", "card.png")
            p.screenshot(out)
            print("saved", out)
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
