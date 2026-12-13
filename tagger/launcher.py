import sys

from mplay3r_tagger.app import main

if __name__ == "__main__":
    if "--smoke-test" in sys.argv:
        import os
        import tempfile

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as data:
            os.environ["MPLAY3R_TAGGER_DATA_DIR"] = data
            main(smoke_test=True)
    else:
        main()
