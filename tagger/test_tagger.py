import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from mplay3r_tagger.soulseek import AlbumJob, Download, Soulseek
from mplay3r_tagger.tags import discover


class ScanTests(unittest.TestCase):
    def test_overlapping_inputs(self):
        with tempfile.TemporaryDirectory(dir=".") as folder:
            song = Path(folder) / "song.FLAC"
            song.touch()
            (song.parent / "cover.jpg").touch()
            found = discover([os.path.relpath(song), str(song.parent.absolute()), ""])
            self.assertEqual(found, {str(song.parent.absolute()): [str(song.absolute())]})


class TransferTests(unittest.TestCase):
    def setUp(self):
        self.service = Soulseek(Mock(), Mock())
        self.service.client = Mock()
        hit = SimpleNamespace(name="one", path="one", user="peer", size=10, quality="FLAC")
        self.job = AlbumJob("id", "query", "album", SimpleNamespace(
            user="peer", files=[hit, hit], quality="FLAC", size=20))
        self.service.albums["id"] = self.job
        self.service._full_listing = Mock(return_value=None)
        self.service._call = Mock(return_value=None)

    def test_stop_during_listing_then_retry(self):
        self.service._start = Mock()
        self.service._call.side_effect = lambda *args: self.service.abort("id")
        self.service._start_album(self.job)
        self.service._start.assert_not_called()
        self.assertEqual(self.job.state, "aborted")
        self.service._call.side_effect = None
        self.service.retry("id")
        self.assertEqual(self.service._start.call_count, 2)
        self.assertEqual(self.job.state, "downloading")

    def test_fast_first_track_does_not_finish_album(self):
        def start(dl):
            if self.job.dl_ids:
                self.service._check_album(self.job)
            else:
                dl.state = "complete"
        self.service._start = start
        self.service._start_album(self.job)
        self.assertEqual(self.job.state, "downloading")
        self.assertEqual(len(self.job.dl_ids), 2)

    def test_failed_alternative_is_retryable(self):
        dl = Download("dl", "song", "peer", "song", "song", 10, "FLAC", state="switching")
        self.service.downloads[dl.id] = dl
        self.service.client.transfers.download = AsyncMock(side_effect=OSError("offline"))
        asyncio.run(self.service._start_async(dl))
        self.assertEqual((dl.state, dl.error), ("failed", "offline"))
        self.service._start = Mock()
        self.service.retry(dl.id)
        self.service._start.assert_called_once_with(dl)

class FolderSearchTests(unittest.TestCase):
    def setUp(self):
        from mplay3r_tagger.soulseek import SearchState, Hit
        self.service = Soulseek(Mock(), Mock())
        def hit(i, user, directory, ext):
            name = f"{i}.{ext}"
            return Hit(str(i), user, directory + chr(92) + name, name, directory, ext,
                       100, 320, 100, 0, 0, False, True, 10000, 0)
        self.state = SearchState(7, "Artist", "mp3", 0, hits=[
            hit(1, "peer", "Album", "mp3"), hit(2, "peer", "Album", "mp3"),
            hit(3, "peer", "Album", "flac"), hit(4, "other", "Album", "mp3"),
            hit(5, "peer", "Other", "mp3")])
        self.service.searches[7] = self.state

    def test_folder_resolves_exact_peer_path_and_format(self):
        self.state.hits.append(self.state.hits[0])
        self.assertIsNone(self.service.folder(8, "1"))
        self.assertIsNone(self.service.folder(7, "expired"))
        folder = self.service.folder(7, "2")
        self.assertEqual([f.name for f in folder.files], ["1.mp3", "2.mp3"])

    def test_remote_listing_adds_missing_tracks(self):
        def file(name):
            return SimpleNamespace(filename=name, filesize=200, attributes=[])
        directory = SimpleNamespace(name="Album", files=[file(n) for n in (
            "1.mp3", "6.mp3", "cover.jpg", "3.flac", r"Other\7.mp3")])
        client = self.service.client = Mock()
        client.execute = AsyncMock(return_value=[directory])
        folder = self.service.folder(7, "1")
        self.service._call = lambda coro, timeout: asyncio.run(coro)
        self.service._start = Mock()
        self.service.download_album(folder, "Artist", "Album")
        self.assertEqual({c.args[0].name for c in self.service._start.call_args_list},
                         {"1.mp3", "2.mp3", "6.mp3"})
        self.assertEqual(self.service._start.call_count, 3)
        with self.assertRaisesRegex(RuntimeError, "already queued"):
            self.service.download_album(folder, "Artist", "Album")

class AudioScanTests(unittest.TestCase):
    def test_zero_bytes_and_impossible_flac_are_not_tagged(self):
        from mplay3r_tagger.tags import read_track
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "broken.flac"
            path.touch()
            self.assertIn("0 bytes", read_track(path).error)
            header = bytearray(b"fLaC\x80\0\0\x22" + bytes(34))
            header[8:12] = b"\x10\0\x10\0"
            header[12:15] = (500).to_bytes(3, "big")
            header[18:26] = ((44100 << 44) | (1 << 41) | (15 << 36) | 44100).to_bytes(8, "big")
            path.write_bytes(header + bytes(100))
            track = read_track(path)
            self.assertIn("Incomplete FLAC", track.error)
            self.assertEqual(track.pending_parts(), [])

    def test_bitrate_save_repair_and_undo(self):
        import shutil
        import subprocess
        from mplay3r_tagger.app import Controller
        from mplay3r_tagger.tags import read_track
        from mplay3r_tagger.writer import Journal, build_job, run_job
        from mplay3r_tagger.settings import Settings
        if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
            self.skipTest("Test fixture needs ffmpeg and ffprobe")
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            mp3, flac = folder/"song.mp3", folder/"song.flac"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=3",
                            "-b:a", "192k", str(mp3), str(flac)], check=True)
            expected = read_track(flac).bitrate
            data = bytearray(flac.read_bytes())
            data[21] &= 0xf0
            data[22:26] = bytes(4)
            flac.write_bytes(data)
            c = Controller.__new__(Controller)
            import threading
            c.lock, c.scan_lock = threading.RLock(), threading.Lock()
            c.settings, c.folders, c.lookup = Settings(), {}, None
            c.emit, c.push = Mock(), Mock()
            c.journal = Journal(folder/"undo")
            c.add_paths([str(folder)])
            self.assertEqual(read_track(flac).current["bitrate"], str(expected))
            sid = c.journal.list()[0]["id"]
            fp = next(iter(c.folders.values()))
            job = build_job(fp, {"tags"}, c.settings)
            run_job(job, c.journal)
            self.assertEqual(read_track(mp3).current["bitrate"], "192")
            self.assertEqual(c.journal.rollback(sid), (1, []))
            self.assertEqual(read_track(flac).current["bitrate"], "")


class LayoutTests(unittest.TestCase):
    def test_strip_artist_prefix(self):
        from mplay3r_tagger.planner import strip_artist_prefix
        self.assertEqual(strip_artist_prefix("GHOST MOUNTAIN - OCTOBER COUNTRY", "Ghost Mountain"), "OCTOBER COUNTRY")
        self.assertEqual(strip_artist_prefix("Beach House", "Beach House"), "Beach House")
        self.assertEqual(strip_artist_prefix("Moon Safari", "Air"), "Moon Safari")

    def test_untagged_album_lands_in_artist_dash_album(self):
        from mplay3r_tagger.models import Folder
        from mplay3r_tagger.planner import _clean_album, _target_for
        from mplay3r_tagger.settings import Settings
        from mplay3r_tagger.tags import empty_tags
        from mplay3r_tagger.models import Track
        lib = tempfile.mkdtemp()
        s = Settings(library_dir=lib, rename_files=True)
        cur = {**empty_tags(), "title": "MOULDER", "track": "1", "album": "GHOST MOUNTAIN - OCTOBER COUNTRY",
               "albumArtist": "Ghost Mountain", "artist": "Ghost Mountain", "year": "2025"}
        t = Track(id="a", path=os.path.join(lib, "x", "a.mp3"), folder=os.path.join(lib, "x"), file_name="a.mp3",
                  ext=".mp3", format="MP3", file_size=1, duration=1.0, bitrate=320, sample_rate=44100, bit_depth=None,
                  current=cur, proposed=dict(cur))
        t.origin = "soulseek"
        _clean_album(t)
        self.assertEqual(t.effective()["album"], "OCTOBER COUNTRY")
        target = _target_for(t, Folder(id="x", folder="x", name="x", hint_artist="", hint_album="", hint_year="", local_cover_path=None, tracks=[t]), s)
        self.assertEqual(target, os.path.join(lib, "Ghost Mountain - OCTOBER COUNTRY", "01 - MOULDER.mp3"))

    def test_old_default_layout_migrates_once(self):
        import json
        from mplay3r_tagger import settings as st
        d = tempfile.mkdtemp()
        os.environ["MPLAY3R_TAGGER_DATA_DIR"] = d
        try:
            Path(d, "settings.json").write_text(json.dumps({"folder_template": "{albumartist}/{album} ({year})"}))
            self.assertEqual(st.load_settings().folder_template, "{albumartist} - {album}")
            st.update_settings(st.load_settings(), {"folder_template": "{albumartist}/{album} ({year})"})
            self.assertEqual(st.load_settings().folder_template, "{albumartist}/{album} ({year})")
        finally:
            del os.environ["MPLAY3R_TAGGER_DATA_DIR"]

    def test_folder_uses_online_names(self):
        from mplay3r_tagger.models import Folder, Track
        from mplay3r_tagger.planner import _target_for, merge_proposed
        from mplay3r_tagger.settings import Settings
        from mplay3r_tagger.tags import empty_tags
        lib = tempfile.mkdtemp()
        s = Settings(library_dir=lib, rename_files=True)
        cur = {**empty_tags(), "title": "Moulder", "track": "1", "album": "october country [WEB 320]",
               "albumArtist": "GHOST MOUNTAIN", "artist": "GHOST MOUNTAIN"}
        t = Track(id="a", path=os.path.join(lib, "x", "a.mp3"), folder=os.path.join(lib, "x"), file_name="a.mp3",
                  ext=".mp3", format="MP3", file_size=1, duration=1.0, bitrate=320, sample_rate=44100, bit_depth=None,
                  current=cur, proposed=dict(cur))
        t.origin = "soulseek"
        merge_proposed(t, {"album": "October Country", "albumArtist": "Ghost Mountain", "artist": "Ghost Mountain",
                           "title": "Moulder"}, s)
        t.source = "MusicBrainz"
        self.assertEqual(t.effective()["album"], "October Country")
        t.accepted.remove("album")  # even with the file's own album kept, the folder uses the release's
        fp = Folder(id="x", folder="x", name="x", hint_artist="", hint_album="", hint_year="", local_cover_path=None, tracks=[t])
        self.assertEqual(_target_for(t, fp, s), os.path.join(lib, "Ghost Mountain - October Country", "01 - Moulder.mp3"))

class GenreTests(unittest.TestCase):
    def test_genre_sources(self):
        from mplay3r_tagger.lookup import _mb_genres, clean_genres, remove_non_genres
        self.assertEqual(_mb_genres({"tags": [{"name": "tour dates", "count": 50}],
                                     "genres": [{"name": "dubstep"}]}, 4), ["Dubstep"])
        self.assertEqual(clean_genres(["special-purpose artist; Special Purpose; Compilation; UK Garage; French House"]), ["UK Garage", "French House"])
        self.assertEqual(remove_non_genres("Canadian; Drain Gang; Free Car Music; R&B; Dutch Trance"),
                         "Drain Gang; Free Car Music; R&B; Dutch Trance")
        self.assertEqual(remove_non_genres("Special Purpose Artist; Compilation"), "")

    def test_freeform_tags_need_confirmation(self):
        from mplay3r_tagger.lookup import Lookup
        with tempfile.TemporaryDirectory() as tmp:
            lookup = Lookup(Mock(), Path(tmp))
            lookup.fetch_bytes = Mock(return_value=b"house\ntrance\n" * 70)
            self.assertEqual(lookup._verified_tags(["Seen in concert", "House", "Rock; trance"]), ["House"])
            self.assertEqual(lookup._verified_tags(["Trance"]), ["Trance"])
            lookup.fetch_bytes.assert_called_once()
            self.assertEqual(lookup.artist_microgenres("Various Artists", Mock()), [])
            lookup.pool.shutdown()
