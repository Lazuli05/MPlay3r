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
