"""Run the accuracy tests (dev/test.html) in headless Edge or Chrome and print the results.

    python dev/run_tests.py            # exit code 0 = every strict check passed
    python dev/run_tests.py --shot X   # also save a screenshot of the results page to X
"""
import argparse
import sys

from cdp import Browser, serve


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--shot", help="save a screenshot of the results page here")
    ap.add_argument("--only", help="run only the suites whose name contains this text, e.g. Ablation")
    args = ap.parse_args()

    server, base = serve()
    try:
        with Browser() as browser:
            page = browser.page()
            if args.shot:
                page.viewport(1000, 900, scale=1)
            page.goto(f"{base}/dev/test.html" + (f"?only={args.only}" if args.only else ""))
            page.wait_for("typeof window.centsibleTests !== 'undefined'", timeout=30)
            res = page.eval("window.centsibleTests")
            if args.shot:
                page.screenshot(args.shot, full_page=True)
            errors = [c for c in page.console if c[0] in ("error", "exception")]
    finally:
        server.shutdown()

    if res.get("error"):
        print(res["error"])
        return 1
    for s in res["suites"]:
        tag = ("PASS" if s["pass"] else "FAIL") if s["strict"] else "info"
        print(f"[{tag}] {s['name']}\n       {s['summary']}")
        for d in s["details"]:
            print(f"         - {d}")
    for sr, p in res["perf"].items():
        print(f"speed: {p['ms']:.2f} ms per analysis at {sr} Hz ({p['window']}-sample window, {p['fft']}-point FFT)")
    for kind, text in errors:
        print(f"console {kind}: {text}")
    print(f"\n{'ALL STRICT CHECKS PASSED' if res['pass'] else 'SOME STRICT CHECKS FAILED'} in {res['seconds']:.1f} s")
    return 0 if res["pass"] and not errors else 1


if __name__ == "__main__":
    sys.exit(main())
