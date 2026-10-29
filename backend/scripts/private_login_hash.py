"""Create only a private password verifier; never accept a passphrase in argv."""

import argparse
import getpass
import hmac
import os
from pathlib import Path
import sys
import warnings

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from developer_auth import PrivateConfigurationError, check_private, safe_path, windows_acl
from private_login import create_verifier


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path,
                        help="New private verifier file outside the checkout/synced folders.")
    args = parser.parse_args()
    destination = safe_path(args.out.expanduser())
    if destination.exists():
        raise PrivateConfigurationError("Refusing to overwrite an existing file.")
    if not sys.stdin.isatty():
        raise PrivateConfigurationError("Run in an interactive terminal for hidden passphrase prompts.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        first = getpass.getpass("Permanent Jarvis passphrase (at least 12 characters): ")
        second = getpass.getpass("Confirm permanent passphrase: ")
    if not hmac.compare_digest(first.encode("utf-8"), second.encode("utf-8")):
        raise PrivateConfigurationError("Passphrases did not match; nothing was written.")
    verifier = create_verifier(first)
    if not destination.parent.exists():
        destination.parent.mkdir(mode=0o700, parents=True)
        if sys.platform == "win32":
            windows_acl(destination.parent, create=True)
    check_private(destination.parent, directory=True)
    fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        file.write(verifier)
    check_private(destination)
    print(f"Verifier written to {destination}. Set its contents as JARVIS_PRIVATE_LOGIN_HASH in Render.")


if __name__ == "__main__":
    try:
        main()
    except UnicodeError:
        print("Use a valid UTF-8 passphrase; nothing was written.", file=sys.stderr)
        raise SystemExit(1) from None
    except (PrivateConfigurationError, ValueError, getpass.GetPassWarning) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1) from None
    except OSError:
        print("Could not write the private verifier file. Check its path and permissions.", file=sys.stderr)
        raise SystemExit(1) from None
