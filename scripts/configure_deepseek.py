"""Configure the project key from a local terminal without echoing it."""
import getpass
import sys
from pathlib import Path

if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.config import save_api_key


def main():
    print("Configure DeepSeek for AI Viewing Companion.")
    print("The key stays in this project .env. Input is hidden. Ctrl+C cancels.")
    try:
        save_api_key(getpass.getpass("DeepSeek API Key: "))
    except (KeyboardInterrupt, EOFError):
        raise SystemExit("\nCancelled; configuration unchanged.") from None
    except (UnicodeError, OSError):
        raise SystemExit("Could not update the project .env.") from None
    except ValueError:
        raise SystemExit("Invalid or empty key; configuration unchanged.") from None
    print("Saved. Refresh the status in the app; no server restart is needed.")


if __name__ == "__main__":
    main()
