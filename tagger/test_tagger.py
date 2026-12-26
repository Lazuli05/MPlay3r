import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from unittest.mock import patch

from aioslsk.transfer.state import TransferState

from mplay3r_tagger.app import album_moves
from mplay3r_tagger.soulseek import AlbumJob, Download, Hit, Soulseek, delete_download_files
from mplay3r_tagger.tags import discover


class ScanTests(unittest.TestCase):
    def test_overlapping_inputs(self):
        with tempfile.TemporaryDirectory(dir=".") as folder:
            song = Path(folder) / "song.FLAC"
            song.touch()
            (song.parent / "cover.jpg").touch()
            found = discover([os.path.relpath(song), str(song.parent.absolute()), ""])
            self.assertEqual(found, {str(song.parent.absolute()): [str(song.absolute())]})


class SharingTests(unittest.TestCase):
    def test_share_and_stop(self):
        from aioslsk.client import SoulSeekClient
        from aioslsk.settings import CredentialsSettings, Settings

        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "song.txt").touch()
            service = Soulseek(Mock(), Mock())
            service._ensure_loop()
            service.client = client = SoulSeekClient(Settings(credentials=CredentialsSettings(username="a", password="b")))
            upload = Mock(is_finalized=Mock(return_value=False))
            client.transfers = Mock(get_uploads=Mock(return_value=[upload]), abort=AsyncMock())

            async def wait():
                await service.scan

            service.share([folder])
            service._call(wait())
            self.assertEqual(client.shares.get_stats()[1], 1)
            client.transfers.abort.assert_not_awaited()
            service.share([])
            service._call(wait())
            self.assertEqual(client.shares.get_stats()[1], 0)
            client.transfers.abort.assert_awaited_once_with(upload)

    def test_kicked_session_stays_signed_out(self):
        from mplay3r_tagger.player import Player

        player = Player.__new__(Player)
        player.shares, player.c, player.sign_in = ["music"], Mock(), Mock()
        player.c.slsk.kicked = True
        with self.assertRaises(ValueError):
            player.share()
        player.shares = []
        player.share()
        player.shares = ["music"]
        player.share()
        player.sign_in.assert_called_once()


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

class CancelTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "Untagged"
        self.root.mkdir()
        self.service = Soulseek(Mock(), Mock())
        self.service.client = Mock()
        self.service._call = Mock(return_value=None)

    def tearDown(self):
        self.tmp.cleanup()

    def file(self, *parts):
        p = self.root.joinpath(*parts)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x")
        return p

    @staticmethod
    def transfer(path):
        return SimpleNamespace(local_path=str(path) if path else None, is_download=lambda: True)

    def test_deletes_only_listed_files_inside_root(self):
        mine = self.file("song.flac")
        other = self.file("someone else.flac")
        outside = Path(self.tmp.name) / "library.flac"
        outside.write_bytes(b"x")
        deleted, failed = delete_download_files([str(mine), str(outside), str(self.root)], str(self.root))
        self.assertEqual((deleted, failed), ([str(mine)], []))
        self.assertTrue(other.exists())
        self.assertTrue(outside.exists())
        self.assertTrue(self.root.is_dir())

    def test_removes_folders_left_empty_but_not_root(self):
        a = self.file("Album", "CD1", "01.flac")
        b = self.file("Album", "CD2", "01.flac")
        keep = self.file("Other", "01.flac")
        delete_download_files([str(a), str(b)], str(self.root))
        self.assertFalse((self.root / "Album").exists())
        self.assertTrue(keep.exists())
        self.assertTrue(self.root.is_dir())
        only = self.file("only.flac")
        delete_download_files([str(only)], str(self.root))
        self.assertTrue(self.root.is_dir())

    def test_keeps_folder_with_other_files(self):
        mine = self.file("Album", "01.flac")
        theirs = self.file("Album", "cover.jpg")
        delete_download_files([str(mine)], str(self.root))
        self.assertTrue(theirs.exists())

    def test_cancel_album_deletes_partial_finished_and_earlier_attempt_files(self):
        done = self.file("01 Intro.flac")
        partial = self.file("02 Song.flac")
        earlier = self.file("01 Intro (1).flac")
        unrelated = self.file("03 Other.flac")
        job = AlbumJob("job", "q", "Album", SimpleNamespace(user="peer", files=[], quality="FLAC", size=2),
                       dl_ids=["a", "b"])
        old = Download("old", "x", "peer", "p0", "n", 1, "FLAC", state="aborted", group="job")
        old.files.add(str(earlier))
        a = Download("a", "x", "peer", "p1", "n", 1, "FLAC", state="complete", group="job",
                     local_path=str(done), _transfer=self.transfer(done))
        t = self.transfer(partial)
        b = Download("b", "x", "peer", "p2", "n", 1, "FLAC", state="downloading", group="job", _transfer=t)
        self.service.albums["job"] = job
        self.service.downloads.update({"old": old, "a": a, "b": b})
        self.service.by_transfer[id(t)] = b
        res = self.service.cancel("job", str(self.root))
        self.assertEqual(res["deleted"], 3)
        self.assertEqual(self.service._call.call_count, 1)
        self.assertFalse(done.exists() or partial.exists() or earlier.exists())
        self.assertTrue(unrelated.exists())
        self.assertEqual((self.service.albums, self.service.downloads, self.service.by_transfer), ({}, {}, {}))
        self.assertEqual(self.service.downloads_state(), [])

    def test_progress_records_path_before_abort_clears_it(self):
        from aioslsk.transfer.state import TransferState
        partial = self.file("song.flac")
        t = SimpleNamespace(local_path=str(partial), is_download=lambda: True, filesize=10)
        dl = Download("d", "q", "peer", "p", "n", 10, "FLAC", _transfer=t)
        self.service.downloads["d"] = dl
        self.service.by_transfer[id(t)] = dl
        snap = SimpleNamespace(state=TransferState.DOWNLOADING, bytes_transfered=1, speed=1)
        asyncio.run(self.service._on_progress(SimpleNamespace(updates=[(t, None, snap)])))
        t.local_path = None
        res = self.service.cancel("d", str(self.root))
        self.assertEqual(res["deleted"], 1)
        self.assertFalse(partial.exists())

    def test_upload_paths_are_never_recorded(self):
        shared = self.file("shared.flac")
        t = SimpleNamespace(local_path=str(shared), is_download=lambda: False)
        dl = Download("d", "q", "peer", "p", "n", 10, "FLAC", _transfer=t)
        self.service.downloads["d"] = dl
        self.service.cancel("d", str(self.root))
        self.assertTrue(shared.exists())

    def test_finished_song_handed_to_tagger_is_kept(self):
        song = self.file("song.flac")
        dl = Download("d", "q", "peer", "p", "n", 1, "FLAC", state="complete", local_path=str(song), handed_off=True)
        self.service.downloads["d"] = dl
        self.assertIsNone(self.service.cancel("d", str(self.root)))
        self.assertTrue(song.exists())
        self.assertIn("d", self.service.downloads)


def _hit(name, ext="mp3"):
    return Hit(name, "peer", "Music\\Album\\" + name, name, "Music\\Album", ext, 10, 320, 0, 0, 0,
               False, True, 0, 0, quality="MP3 320")


class SoulseekCase(unittest.TestCase):
    def setUp(self):
        self.service = Soulseek(Mock(), Mock())
        self.service.client = Mock()
        self.service._call = Mock(return_value=None)
        self.service._full_listing = Mock(return_value=None)
        self.transfers = {}
        self.service._start = self.start
        self.requests = []
        p = patch("mplay3r_tagger.soulseek.asyncio.run_coroutine_threadsafe",
                  side_effect=lambda coro, loop: self.requests.append(coro))
        p.start()
        self.addCleanup(p.stop)

    def tearDown(self):
        for c in self.requests:
            c.close()

    def start(self, dl):
        t = self.transfers.setdefault(dl.path, SimpleNamespace(
            local_path=None, is_download=lambda: True, filesize=10, fail_reason=None, place_in_queue=None))
        dl._transfer, dl.state, dl.last_progress = t, "queued", time.time()
        self.service.by_transfer[id(t)] = dl

    def event(self, dl, state, reason=None):
        snap = SimpleNamespace(state=state, bytes_transfered=10 if state == TransferState.COMPLETE else 0,
                               speed=0, fail_reason=reason, abort_reason=reason)
        asyncio.run(self.service._on_progress(SimpleNamespace(updates=[(dl._transfer, None, snap)])))

    def run_requests(self):
        self.service.client.transfers.download = AsyncMock(side_effect=lambda user, path: self.transfers[path])
        pending, self.requests = self.requests, []
        for c in pending:
            asyncio.run(c)

    def album(self, n=3, extras=()):
        folder = SimpleNamespace(user="peer", folder="Music\\Album", files=[_hit(f"{i:02} Song.mp3") for i in range(1, n + 1)],
                                 extras=list(extras), quality="MP3 320", size=10 * n)
        job = self.service.download_album(folder, "q", "Album")
        return job, [self.service.downloads[i] for i in job.dl_ids]

class DeferTests(SoulseekCase):
    def test_refused_album_file_waits_then_album_finishes(self):
        job, (a, b, c) = self.album()
        self.event(c, TransferState.FAILED, "Too many files")
        self.assertEqual((c.state, job.state), ("waiting", "downloading"))
        card = self.service.downloads_state()[0]
        self.assertEqual((card["state"], card["total"]), ("queued", 3))
        self.assertIn("waiting", card["note"])
        self.event(a, TransferState.COMPLETE)
        self.assertEqual(c.state, "queued")
        self.run_requests()
        self.event(b, TransferState.COMPLETE)
        self.event(c, TransferState.COMPLETE)
        self.assertEqual(job.state, "complete")

    def test_megabytes_limit_and_refused_start_also_wait(self):
        job, (a, b) = self.album(2)
        self.event(b, TransferState.FAILED, "Too Many Megabytes")
        self.assertEqual(b.state, "waiting")
        dl = Download("s", "song", "peer", "p", "n", 10, "MP3", state="queued")
        self.service.downloads["s"] = dl
        self.service.client.transfers.download = AsyncMock(side_effect=RuntimeError("Too many files"))
        asyncio.run(self.service._start_async(dl))
        self.assertEqual(dl.state, "waiting")

    def test_single_song_waits_instead_of_switching_source(self):
        dl = Download("s", "song", "peer", "Music\\a.mp3", "a.mp3", 10, "MP3",
                      alternatives=[_hit("other.mp3")])
        self.start(dl)
        self.service.downloads["s"] = dl
        self.event(dl, TransferState.FAILED, "Too many files")
        self.assertEqual((dl.state, dl.user, len(dl.alternatives)), ("waiting", "peer", 1))
        self.assertEqual(self.service.downloads_state()[0]["state"], "queued")

    def test_backoff_asks_again_while_peer_is_busy(self):
        job, (a, b, c) = self.album()
        self.event(c, TransferState.FAILED, "Too many files")
        c.retry_at = time.time() - 1
        c.deferred_since = time.time() - 10 * 60
        self.service._check_deferred(time.time())
        self.assertEqual(c.state, "queued")
        self.assertEqual(len(self.requests), 1)

    def test_gives_up_when_peer_keeps_refusing_and_nothing_moves(self):
        dl = Download("s", "song", "peer", "Music\\a.mp3", "a.mp3", 10, "MP3")
        self.start(dl)
        self.service.downloads["s"] = dl
        self.event(dl, TransferState.FAILED, "Too many files")
        dl.deferred_since = dl.retry_at = time.time() - 200
        self.service._check_deferred(time.time())
        self.assertEqual(dl.state, "failed")
        self.assertIn("Too many files", dl.error)
        alt = Download("t", "song", "peer", "Music\\b.mp3", "b.mp3", 10, "MP3", alternatives=[_hit("x.mp3")])
        self.start(alt)
        self.service.downloads["t"] = alt
        self.event(alt, TransferState.FAILED, "Too many files")
        alt.deferred_since = alt.retry_at = time.time() - 200
        self.service._check_deferred(time.time())
        self.assertEqual((alt.state, alt.name), ("switching", "x.mp3"))

    def test_cancel_drops_waiting_files(self):
        with tempfile.TemporaryDirectory() as root:
            job, (a, b, c) = self.album()
            self.event(c, TransferState.FAILED, "Too many files")
            self.service.cancel(job.id, root)
            self.assertEqual(c.state, "aborted")
            self.service._wake("peer", 10)
            self.assertEqual(self.requests, [])
            self.assertEqual(self.service.downloads, {})


class AlbumExtrasTests(SoulseekCase):

    def test_extras_are_queued_after_audio_and_never_fail_the_album(self):
        job, files = self.album(2, [_hit("cover.jpg", "jpg"), _hit("01 Song.lrc", "lrc")])
        self.assertEqual([d.extra for d in files], [False, False, True, True])
        a, b, cover, lrc = files
        self.event(cover, TransferState.FAILED, "File not shared.")
        self.event(lrc, TransferState.FAILED, "Too many files")
        self.assertEqual((cover.state, lrc.state, job.state), ("failed", "waiting", "downloading"))
        card = self.service.downloads_state()[0]
        self.assertEqual((card["done"], card["total"]), (0, 2))
        self.event(a, TransferState.COMPLETE)
        self.event(b, TransferState.COMPLETE)
        self.assertEqual(job.state, "downloading")
        self.run_requests()
        self.event(lrc, TransferState.COMPLETE)
        self.assertEqual(job.state, "complete")
        self.assertEqual(self.service.downloads_state()[0]["total"], 2)

    def test_extras_that_never_come_do_not_hold_the_album(self):
        job, (a, cover) = self.album(1, [_hit("cover.jpg", "jpg")])
        self.event(a, TransferState.COMPLETE)
        cover.last_progress = a.last_progress = time.time() - 200
        self.service.client.transfers.abort = AsyncMock()
        client = self.service.client

        sleeps = []

        def sleep(_):
            if sleeps:
                self.service.client = None
            sleeps.append(1)
        with patch("mplay3r_tagger.soulseek.asyncio.sleep", AsyncMock(side_effect=sleep)):
            asyncio.run(self.service._watchdog(client))
        self.assertEqual((cover.state, job.state), ("aborted", "complete"))

    def test_listing_keeps_covers_and_lyrics_but_filters_audio_format(self):
        listing = [SimpleNamespace(name="Music\\Album", files=[
            SimpleNamespace(filename=n, filesize=1, attributes=[])
            for n in ("01 Song.flac", "01 Song.mp3", "01 Song.lrc", "cover.JPG", "notes.txt")])]
        folder = SimpleNamespace(user="peer", folder="Music\\Album", files=[_hit("01 Song.flac", "flac")],
                                 ext="flac", format_ok=True, extras=[])
        service = Soulseek(Mock(), Mock())
        service.client = Mock()
        service.client.execute = AsyncMock(return_value=listing)
        out = asyncio.run(service._full_listing(folder))
        self.assertEqual([h.name for h in out], ["01 Song.flac"])
        self.assertEqual(sorted(h.name for h in folder.extras), ["01 Song.lrc", "cover.JPG"])


class PlayerProgressTests(unittest.TestCase):
    def setUp(self):
        from mplay3r_tagger.player import job_progress
        self.progress = job_progress
        self.hits = [SimpleNamespace(id="h1", path="u\\A\\02.flac"), SimpleNamespace(id="h2", path="u\\A\\03.flac")]
        self.job = SimpleNamespace(state="downloading", import_status="", attempts=1,
                                   folder=SimpleNamespace(files=self.hits, track_of={"h1": 0, "h2": 1}))
        self.files = [
            Download("a", "q", "u", "u\\A\\02.flac", "02.flac", 10, "FLAC", state="complete", progress=1.0,
                     local_path="C:\\dl\\02.flac"),
            Download("b", "q", "u", "u\\A\\03.flac", "03.flac", 10, "FLAC", state="downloading", progress=0.426,
                     local_path="C:\\dl\\03.flac"),
            Download("c", "q", "u", "u\\A\\cover.jpg", "cover.jpg", 1, "", state="queued", extra=True),
        ]

    def test_downloading_maps_files_to_release_tracks(self):
        p = self.progress(self.job, self.files, [1, 2])
        self.assertEqual(p["phase"], "downloading")
        self.assertEqual(p["tracks"], [{"i": 1, "state": "downloaded", "pct": 100},
                                       {"i": 2, "state": "downloading", "pct": 42}])

    def test_saving_marks_each_written_song(self):
        self.job.state, self.job.import_status = "complete", "Saving"
        write = SimpleNamespace(results=[{"path": "C:\\untagged\\A\\02.flac", "ok": True}])
        p = self.progress(self.job, self.files, [1, 2], write)
        self.assertEqual(p["phase"], "saving")
        self.assertEqual([t["state"] for t in p["tracks"]], ["tagged", "tagging"])
        self.job.import_status = "Tagging"
        self.assertEqual({t["state"] for t in self.progress(self.job, self.files, [1, 2])["tracks"]}, {"tagging"})


class AlbumMoveTests(unittest.TestCase):
    def test_lyrics_follow_track_name_and_covers_never_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, dest = Path(tmp) / "flat", Path(tmp) / "Album"
            src.mkdir()
            dest.mkdir()
            (dest / "cover.jpg").write_bytes(b"old")

            def dl(remote, local, extra=False):
                (src / local).write_bytes(b"x")
                return SimpleNamespace(path="Music\\Album\\" + remote, local_path=str(src / local), extra=extra)
            files = [dl("cover.jpg", "cover (1).jpg", True), dl("01 Song.lrc", "01 Song (2).lrc", True),
                     dl("01 Song.mp3", "01 Song (1).mp3")]
            moves = {Path(s).name: t.name for s, t in album_moves(files, dest)}
            self.assertEqual(moves, {"01 Song (1).mp3": "01 Song (1).mp3", "01 Song (2).lrc": "01 Song (1).lrc",
                                     "cover (1).jpg": "cover (1).jpg"})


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
        names = [c.args[0].name for c in self.service._start.call_args_list]
        self.assertEqual(set(names[:3]), {"1.mp3", "2.mp3", "6.mp3"})
        self.assertEqual(names[3:], ["cover.jpg"])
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


class AutoAlbumTests(unittest.TestCase):
    def setUp(self):
        import threading
        from mplay3r_tagger.app import Api, Controller
        from mplay3r_tagger.models import AlbumCandidate, ReleaseTrack
        from mplay3r_tagger.settings import Settings
        from mplay3r_tagger.writer import Journal
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.c = c = Controller.__new__(Controller)
        from mplay3r_tagger.local_library import LocalLibrary
        c.local = LocalLibrary()
        c.release_titles = {}
        env = patch.dict(os.environ, MUQ_DATA_DIR=temp.name)
        env.start()
        self.addCleanup(env.stop)
        c.lock, c.scan_lock = threading.RLock(), threading.Lock()
        c.folders, c.auto_writes, c.album_cands = {}, {}, {}
        c.settings = Settings(library_dir=str(self.root / "Music"))
        c.settings.soulseek.download_dir = str(self.root / "Untagged")
        c.settings.soulseek.auto_lookup = c.settings.soulseek.auto_save = False
        c.journal = Journal(self.root / "journal")
        c.emit, c.push, c.writer, c.slsk, c.lookup = Mock(), Mock(), Mock(), Mock(), Mock()
        c.server = Mock()
        c.lookup.best_cover.return_value = None
        c.lookup.pool.submit.return_value.result.return_value = SimpleNamespace(text="Test lyric", synced=False)
        self.api = Api(c)
        self.release = AlbumCandidate("dz:42", "Deezer", "Night", "Artist", "2024", "2024",
                                      [], "", 1, "", "", "", 1, [ReleaseTrack("Starlight", "Artist", 1, 1, 1, 1, 3)])
        c.lookup.resolve_album.return_value = self.release

    def test_selected_release_pinned_for_manual_and_automatic_search(self):
        c = self.c

        self.api.preview_release("dz:42")
        c.slsk.search.return_value = 7
        self.assertEqual(self.api.selected_album("dz:42", "either", True)["ticket"], 7)
        c.slsk.download_album.assert_not_called()
        c.slsk.best_albums.return_value = [Mock(free_slot=True), Mock()]
        with patch("mplay3r_tagger.app.time.time", side_effect=[0, 9, 9]), patch("mplay3r_tagger.app.time.sleep"):
            self.api.selected_album("dz:42", "either")
        self.assertIs(c.slsk.download_album.call_args.kwargs["auto_release"], self.release)
        self.assertEqual(c.slsk.set_album.call_args.args[1]["tracks"][0]["title"], "Starlight")
        c.lookup.search_albums.assert_not_called()
        with self.assertRaises(ValueError):
            self.api.selected_album("dz:invalid", "flac")

    def complete_download(self, title):
        import shutil
        import subprocess
        if not shutil.which("ffmpeg"):
            self.skipTest("Audio fixture requires ffmpeg")
        path = self.root / "01 - Starlight.flac"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=3",
                        "-metadata", "title=" + title, "-metadata", "album=Old", str(path)], check=True)
        job = AlbumJob("job", "q", "Artist - Night", Mock(), auto_release=self.release)
        self.c._collect_album(job, [SimpleNamespace(path=path.name, local_path=str(path))])
        return job

    def test_auto_writes_tags_and_moves_to_music(self):
        from mplay3r_tagger.writer import run_job
        from mplay3r_tagger.tags import read_track
        job = self.complete_download("Starlight")
        write = self.c.writer.add.call_args.args[0]
        run_job(write, self.c.journal)
        self.c._job_done(write)
        self.assertEqual(job.import_status, "In library")
        path = self.root / "Music" / "Artist - Night" / "01 - Starlight.flac"
        self.assertTrue(path.exists())
        self.assertEqual(read_track(path).current["album"], "Night")
        self.assertFalse(self.c.settings.soulseek.auto_save)

    def test_mismatch_stays_untagged(self):
        job = self.complete_download("Entirely Different")
        self.c.writer.add.assert_not_called()
        self.assertEqual(job.import_status, "Review in Tagger")
        self.assertTrue(list((self.root / "Untagged").rglob("*.flac")))

    def test_remix_single_requires_matching_release_remixer_and_duration(self):
        from mplay3r_tagger.planner import _release_mapping
        r = self.release
        r.title = "Starlight (Artist Remix)"
        local = SimpleNamespace(error="", duration=3, current={
            "album": r.title, "title": r.title, "artist": "Original singer", "track": "1", "disc": "1"})
        self.assertGreaterEqual(_release_mapping([local], r)[0], 0.8)
        local.duration = 40
        self.assertEqual(_release_mapping([local], r)[0], 0)
        local.duration = 3
        local.current["title"] = "Starlight (Other Remix)"
        self.assertEqual(_release_mapping([local], r)[0], 0)

    def test_group_before_limit_and_preserve_distinct_editions(self):
        c = self.c
        c.lookup._parallel.side_effect = lambda *funcs: [f() for f in funcs]
        rows = [{"id": str(i), "title": "Night", "artist-credit": [{"name": "Artist"}],
                 "country": "JP", "disambiguation": "limited edition cassette"} for i in range(21)]
        rows[-1]["disambiguation"] = "deluxe edition"
        c.lookup.fetch_json.side_effect = [{"releases": rows},
            {"data": [{"id": 42, "title": "Night (Deluxe Edition)", "artist": {"name": "Artist"}}]},
            {"results": [{"collectionId": 3, "collectionName": "Night", "artistName": "Someone else"}]}]
        albums = self.api.web_releases("Night")
        self.assertEqual({(x["title"], x["artist"]) for x in albums},
                         {("Night", "Artist"), ("Night (Deluxe Edition)", "Artist"), ("Night", "Someone else")})
        self.assertEqual(len(albums), 3)
        c.lookup.fetch_json.side_effect = [None, None, None]
        with self.assertRaises(ConnectionError):
            self.api.web_releases("Offline")

    def test_bare_artist_query_ranks_their_albums_above_same_named_singles(self):
        c = self.c
        c.lookup._parallel.side_effect = lambda *funcs: [f() for f in funcs]
        c.lookup.fetch_json.side_effect = [
            {"releases": [{"id": "1", "title": "Chief Keef", "artist-credit": [{"name": "Someone"}], "track-count": 1}]},
            {"data": [{"id": 7, "title": "Finally Rich", "artist": {"name": "Chief Keef"}, "nb_tracks": 12}]},
            {"results": [{"collectionId": 3, "collectionName": "Chief Keef Type Beat - Single",
                          "artistName": "Producer", "trackCount": 1}]}]
        albums = self.api.web_releases("chief keef")
        self.assertEqual(albums[0]["title"], "Finally Rich")

    def test_complete_partial_album_without_redownloading_existing_song(self):
        import json
        import shutil
        import subprocess
        from mplay3r_tagger.models import ReleaseTrack
        from mplay3r_tagger.player import selection
        from mplay3r_tagger.tags import read_track
        from mplay3r_tagger.writer import run_job
        if not shutil.which("ffmpeg"):
            self.skipTest("Audio fixture requires ffmpeg")
        c = self.c
        full = self.release
        full.tracks[0].total = full.track_count = 2
        full.tracks.append(ReleaseTrack("Moonrise", "Artist", 2, 2, 1, 1, 3))
        single, query = selection(full, 1)
        self.assertEqual((query, len(single.tracks), single.tracks[0].number), ("Artist - Moonrise", 1, 2))
        old = self.root / "Music" / "Loose" / "star.flac"
        old.parent.mkdir(parents=True)
        new = self.root / "02 - Moonrise.flac"
        for path, title in [(old, "Starlight"), (new, "Moonrise")]:
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=3",
                            "-metadata", "artist=Artist", "-metadata", "album=Night",
                            "-metadata", "title=" + title, str(path)], check=True)
        index = self.root / "library" / "index.json"
        index.parent.mkdir()
        index.write_text(json.dumps({"folders": [c.settings.library_dir], "tracks": [
            {"path": str(old), "artist": "Artist", "album": "Night"}]}))
        preview = self.api.preview_release(full.id)
        self.assertTrue(preview["tracks"][0]["owned"])
        self.assertFalse(preview["tracks"][1].get("owned"))
        before = old.read_bytes()
        c.slsk.best_albums.return_value = [Mock(free_slot=True), Mock()]
        with patch("mplay3r_tagger.app.time.time", side_effect=[0, 9, 9]), patch("mplay3r_tagger.app.time.sleep"):
            self.api.selected_album(full.id, "flac")
        args = c.slsk.download_album.call_args
        self.assertEqual([t["title"] for t in args.args[5]], ["Moonrise"])
        self.assertEqual(old.read_bytes(), before)
        job = AlbumJob("job", query, "Artist - Night", Mock(), **args.kwargs)
        c._collect_album(job, [SimpleNamespace(path=new.name, local_path=str(new))])
        write = c.writer.add.call_args.args[0]
        run_job(write, c.journal)
        c._job_done(write)
        self.assertEqual(job.import_status, "In library")
        files = sorted((self.root / "Music").rglob("*.flac"))
        self.assertEqual([p.name for p in files], ["01 - Starlight.flac", "02 - Moonrise.flac"])
        self.assertEqual(files[0].parent, files[1].parent)
        self.assertEqual(job.moved, {str(old): str(files[0])})
        for path in files:
            tagged = read_track(path)
            self.assertEqual(tagged.current["trackTotal"], "2")
            self.assertEqual(tagged.embedded_lyrics, "Test lyric")
        self.assertTrue(self.api.selected_album(full.id, "flac")["owned"])
        self.assertTrue(self.c.get_best_album(query, "flac", single)["owned"])
        c.slsk.search.assert_called_once()
        self.assertEqual(c.journal.rollback(c.journal.list()[0]["id"]), (2, []))
        self.assertTrue(old.exists())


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
        t.accepted.remove("album")
        fp = Folder(id="x", folder="x", name="x", hint_artist="", hint_album="", hint_year="", local_cover_path=None, tracks=[t])
        self.assertEqual(_target_for(t, fp, s), os.path.join(lib, "Ghost Mountain - October Country", "01 - Moulder.mp3"))

class IdentityTests(unittest.TestCase):
    def track(self, tid, title, artist, isrc, album=""):
        from mplay3r_tagger.models import Track
        from mplay3r_tagger.tags import empty_tags
        cur = {**empty_tags(), "title": title, "artist": artist, "albumArtist": artist, "album": album, "isrc": isrc}
        return Track(id=tid, path=f"C:\\Music\\Club\\{tid}.flac", folder="C:\\Music\\Club", file_name=f"{tid}.flac",
                     ext=".flac", format="FLAC", file_size=1, duration=164.0, bitrate=900, sample_rate=44100,
                     bit_depth=16, current=cur, proposed=dict(cur))

    def song(self, title, artist, album, isrc):
        from mplay3r_tagger.models import SongCandidate
        return SongCandidate("dz:1", "Deezer", title, artist, album, artist, "6", "15", "1", "1", "2024", "2024",
                             [], "", isrc, "", 164.0, "", "", "", "", 0.95)

    def setUp(self):
        from mplay3r_tagger.models import Folder
        from mplay3r_tagger.settings import Settings
        self.settings = Settings(fill_only=True, fetch_lyrics=False, multi_genre=False)
        self.wrong = self.track("a", "One More Time", "Anthony Ramos", "USAT22313737",
                                "TROLLS World Tour (Original Motion Picture Soundtrack)")
        self.right = self.track("b", "B2b", "Charli xcx", "USAT22313738", "BRAT")
        self.fp = Folder(id="f", folder="C:\\Music\\Club", name="Club", hint_artist="", hint_album="", hint_year="",
                         local_cover_path=None, tracks=[self.wrong, self.right], mixed=True)
        self.lookup = Mock()
        self.lookup.isrc_recordings.side_effect = lambda isrc, cancel=None: {
            "USAT22313737": [{"title": "Von dutch", "artist": "Charli xcx", "duration": 164.0}],
            "USAT22313738": [{"title": "B2b", "artist": "Charli xcx", "duration": 160.0}]}[isrc]
        self.lookup.best_cover.return_value = None

    def test_wrong_names_are_replaced_by_the_recordings_song(self):
        from mplay3r_tagger.planner import identity_problem, match_folder
        self.lookup.search_songs.side_effect = lambda title, artist, *a, **k: (
            [self.song("Von dutch", "Charli xcx", "BRAT", "USAT22313737")] if title == "Von dutch"
            else [self.song("B2b", "Charli xcx", "BRAT", "USAT22313738")] if title == "B2b" else [])
        self.assertEqual(identity_problem(self.wrong), "")
        match_folder(self.lookup, self.fp, self.settings, lambda s: None)
        searched = [c.args[:2] for c in self.lookup.search_songs.call_args_list]
        self.assertIn(("Von dutch", "Charli xcx"), searched)
        self.assertNotIn(("One More Time", "Anthony Ramos"), searched)
        eff = self.wrong.effective()
        self.assertEqual((eff["title"], eff["artist"], eff["album"]), ("Von dutch", "Charli xcx", "BRAT"))
        self.assertEqual((identity_problem(self.wrong), identity_problem(self.right)), ("", ""))
        self.assertEqual(self.fp.note, "")

    def test_unresolved_conflict_blocks_the_match(self):
        from mplay3r_tagger.planner import identity_problem, match_folder
        self.lookup.search_songs.side_effect = lambda title, artist, *a, **k: (
            [self.song("B2b", "Charli xcx", "BRAT", "USAT22313738")] if title == "B2b" else [])
        match_folder(self.lookup, self.fp, self.settings, lambda s: None)
        self.assertIn("“Von dutch” by Charli xcx", identity_problem(self.wrong))
        self.assertIn("1 with another song’s recording ID", self.fp.note)
        self.assertEqual(identity_problem(self.right), "")

    def test_musicbrainz_match_with_the_same_isrc_needs_no_lookup(self):
        from mplay3r_tagger.planner import check_identities
        self.right.source, self.right.confidence = "MusicBrainz", 0.9
        self.right.proposed["isrc"] = "USAT22313738"
        self.wrong.current["isrc"] = "not an isrc"
        check_identities(self.lookup, [self.wrong, self.right])
        self.lookup.isrc_recordings.assert_not_called()
        self.assertIsNone(self.right.identity)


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


class WriteSafetyTests(unittest.TestCase):
    def test_rename_never_overwrites_and_undo_restores_replaced_lyrics(self):
        from mplay3r_tagger.writer import Job, Journal, TrackJob, run_job
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            journal = Journal(root / "undo")

            def save(source, target):
                source.parent.mkdir(exist_ok=True)
                source.write_text(source.parent.name)
                track = TrackJob(str(source), ["rename"], {}, [], None, "", None, False, str(target))
                job = Job("1", "f", "l", [track], str(source.parent), "keep", None, None, False, False)
                run_job(job, journal)
                return job

            target = root / "lib" / "song.mp3"
            (root / "a").mkdir()
            (root / "lib").mkdir()
            (root / "a" / "song.lrc").write_text("new")
            target.with_suffix(".lrc").write_text("old")
            with patch("mplay3r_tagger.writer.read_snapshot", return_value=({}, None, "", "")):
                first = save(root / "a" / "song.mp3", target)
                sid = journal.list()[0]["id"]
                second = save(root / "b" / "song.mp3", target)
            self.assertEqual((first.failed, second.failed), (0, 1))
            self.assertEqual(target.read_text(), "a")
            self.assertEqual((root / "b" / "song.mp3").read_text(), "b")
            self.assertEqual(journal.rollback(sid), (1, []))
            self.assertEqual((root / "a" / "song.lrc").read_text(), "new")
            self.assertEqual(target.with_suffix(".lrc").read_text(), "old")

    def test_slash_in_a_tag_does_not_add_a_folder(self):
        from mplay3r_tagger.textmatch import render_template
        tags = {"artist": "AC/DC", "album": "Back\\In Black", "title": "A / B"}
        self.assertEqual(render_template("{albumartist}/{album}", tags), "AC DC/Back In Black")
        self.assertEqual(render_template("{title}", tags), "A B")
