import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from build import build, valid


class CatalogTest(unittest.TestCase):
    def test_check_digits(self):
        for code in ('96385074','036000291452','0036000291452','10012345000017'):
            self.assertTrue(valid(code))
            self.assertFalse(valid(code[:-1]+str((int(code[-1])+1)%10)))
        for code in ('', '00000000', '750oops', '1234567890', '123456789012345'):
            self.assertFalse(valid(code))

    def test_conflicts_zeroes_and_repeatability(self):
        with tempfile.TemporaryDirectory() as d:
            csv=Path(d)/'sample.csv'
            out=Path(d)/'public.txt'
            csv.write_text('codigo,nombre,marca,cantidad,unidad,contenido,categoria,fuente\n'
                           '96385074,Leche entera,Muestra,1,L,,Otros,off\n'
                           '0036000291452,Producto A,Muestra,250,g,,Otros,off\n'
                           '036000291452,Producto B,Muestra,250,g,,Otros,opf\n'
                           '750,,Muestra,250,g,,Otros,opf\n')
            with contextlib.redirect_stdout(io.StringIO()):
                build(csv,out)
                before=out.stat().st_mtime_ns
                build(csv,out)
            self.assertEqual(out.stat().st_mtime_ns,before)
            rows=json.loads(out.read_text())['products']
            self.assertEqual(len(rows),1)
            self.assertEqual(rows[0]['category'],'Lácteos')
            self.assertEqual(rows[0]['pack'],'1 l')
            self.assertEqual(len(csv.with_suffix('.review.jsonl').read_text().splitlines()),3)


if __name__=='__main__':
    unittest.main()
