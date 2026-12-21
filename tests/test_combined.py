"""Read back combined exports made from a scan and planner geometry."""
import json
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

from horus import export, geo, meshops
from horus.jobs import Job
from horus.mesh import Mesh, read_obj


class CombinedTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.d = d = Path(folder.name)
        frame = geo.Frame.from_latlon(51, 10, z0=100)
        self.enterContext(patch.object(export.projects, 'project_dir', return_value=d))
        self.enterContext(patch.object(export.projects, 'load', return_value={'frame': frame.to_dict(), 'name': 'Site'}))
        v = np.array([[-10., -10., 2.5], [10., -10., 2.5], [10., 10., 2.5], [-10., 10., 2.5]])
        f = np.array([[0, 1, 2], [0, 2, 3]], np.int32)
        Image.new('RGB', (32, 32), 'green').save(d / 'land.png')
        scan = Mesh(v, f, (v[:, :2] / 20 + .5).astype('f'), f, None,
                    [dict(name='terrain', texture=str(d / 'land.png'))])
        self.history = meshops.History(d / 'model')
        self.history.push(scan, 'import')
        (d / 'blueprints').mkdir()
        Image.new('RGB', (32, 32), 'red').save(d / 'blueprints' / 'plan.png')
        roof = np.array([[1., 1., 8.25], [6., 1., 8.25], [6., 5., 8.25], [1., 5., 8.25]])
        base = roof.copy()
        base[:, 2] = 2.5
        sides = []
        for i in range(4):
            j = (i + 1) % 4
            sides.extend([base[i], base[j], roof[j], base[i], roof[j], roof[i]])
        self.opts = dict(include_model=True, crop=False, texture_size=256, name='combined',
                         focus=[base[:, :2].tolist()],
                         blueprints=[dict(id='plan', affine=[1, 0, 0, 0, -1, 20])],
                         extra=[dict(positions=roof[f].ravel().tolist(), texture='blueprint:plan'),
                                dict(positions=np.ravel(sides).tolist(), color=[0, 0, 255])])

    def test_pvsol_obj_and_preview(self):
        job = Job('test', 'export')
        preview = export.preview_pvsol(job, 'test', self.opts)
        result = export.export_model(job, 'test', self.opts)
        folder = self.d / 'exports' / result['folder']
        with zipfile.ZipFile(folder.parent / result['file']) as z:
            self.assertEqual(set(z.namelist()), {'combined.obj', 'combined.mtl', 'texture.jpg', 'georeference.txt'})
        m = read_obj(folder / 'combined.obj')
        self.assertEqual(len(m.V), preview['total_vertices'])
        self.assertEqual(len(m.F), 12)
        np.testing.assert_array_equal(m.V.min(0), [-10, 2.5, -10])
        np.testing.assert_array_equal(m.V.max(0), [10, 8.25, 10])
        np.testing.assert_array_equal(m.V[m.F[2]], [[1, 8.25, -1], [6, 8.25, -1], [6, 8.25, -5]])
        with Image.open(m.materials[0]['texture']) as img:
            for face, channel in [(0, 1), (2, 0), (4, 2)]:
                u, v = m.UV[m.FT[face]].mean(0)
                self.assertEqual(np.argmax(img.getpixel((int(u * 256), int((1 - v) * 256)))), channel)
        self.assertEqual(len(self.history.load_current().F), 2)
        with patch.object(export.pvsol_opt, 'PVSOL_MAX_VERTICES', 30):
            with self.assertRaisesRegex(RuntimeError, 'pvsol_too_large'):
                export.export_model(job, 'test', self.opts)

    def test_full_glb(self):
        opts = dict(self.opts, format='glb', preset='full', up='z')
        export.export_model(Job('test', 'export'), 'test', opts)
        data = (self.d / 'exports/combined/combined.glb').read_bytes()
        length = struct.unpack_from('<I', data, 12)[0]
        doc = json.loads(data[20:20 + length])
        self.assertEqual(len(doc['meshes']), 1)
        self.assertEqual(doc['extras']['origin'][2], 100)
        self.assertEqual(doc['accessors'][0]['max'], [10, 10, 8.25])
        self.assertEqual(doc['accessors'][-1]['count'], 36)
