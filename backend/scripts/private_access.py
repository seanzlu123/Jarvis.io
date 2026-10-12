"""Offline operator issuance. Writes credentials to an explicitly named private file.

Requires a NEW >=32-byte JARVIS_AUTH_SIGNING_KEY provided by the operator.
Never reads or changes existing provider credentials; never prints token contents.
"""

import argparse
import os
import json
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from auth import issue_token


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--principal")
    parser.add_argument("--out", required=True)
    parser.add_argument("--setup", action="store_true")
    parser.add_argument("--key-file")
    args = parser.parse_args()
    destination = Path(args.out).resolve()
    if destination.exists():
        raise SystemExit("Refusing to overwrite an existing file.")
    if args.setup:
        token = json.dumps({"JARVIS_AUTH_SIGNING_KEY": secrets.token_urlsafe(48)})
    else:
        if not args.principal or not 1 <= len(args.principal) <= 80:
            raise SystemExit("Invalid principal length.")
        if args.key_file:
            os.environ["JARVIS_AUTH_SIGNING_KEY"] = json.loads(
                Path(args.key_file).read_text()
            )["JARVIS_AUTH_SIGNING_KEY"]
        token = issue_token(args.principal, "jarvis-enrollment", 600)
    descriptor = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(descriptor, "w") as file:
        file.write(token)
    print(
        "Private configuration written; protect the file."
        if args.setup
        else "Enrollment credential written; expires in ten minutes. Protect the file and delete it after enrollment."
    )


if __name__ == "__main__":
    main()
