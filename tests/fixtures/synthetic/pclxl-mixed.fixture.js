/**
 * A mixed job (FR-004, FR-005): PJL switches from PCL 5 to PCL XL and back (PJL Technical
 * Reference, ENTER LANGUAGE). One PCL 5 page, two PCL XL pages, one PCL 5 page, in job order;
 * the job asks for two copies by PJL and duplex printing in the PCL XL part.
 */
import { bytes as cat, cmd, esc, pjl, UEL } from '../../helpers/pcl-builder.js';
import { XlWriter, xlHeader } from '../../helpers/pxl-builder.js';

const pcl5Page = (x) => [esc('E'), cmd('*p', x, 'x', 300, 'Y'), cmd('*c', 600, 'a', 600, 'b', 0, 'P'), '\f', esc('E')];

const w = new XlWriter();
w.beginSession().openDataSource();
for (const x of [1000, 1600]) {
  w.beginPage({ size: 'eA4Paper', duplex: 'eDuplexHorizontalBinding' });
  w.source('pen', null).source('brush', 0).rect([x, 300, x + 400, 700]);
  w.endPage();
}
w.op('CloseDataSource').op('EndSession');

export const description = 'PCL 5 → PCL XL (two pages) → PCL 5 in one PJL job, in job order';
export const bytes = cat(
  UEL, pjl('JOB'), pjl('SET COPIES=2'),
  pjl('ENTER LANGUAGE=PCL'), pcl5Page(0),
  UEL, pjl('ENTER LANGUAGE=PCLXL'), xlHeader(), w.bytes(),
  UEL, pjl('ENTER LANGUAGE=PCL'), pcl5Page(1000),
  UEL, pjl('EOJ'), UEL,
);
export const expect = {
  language: 'mixed',
  pages: 4,
  errors: 0,
  sheets: 3, // the two PCL XL pages print on one duplex sheet
  // the PCL 5 pages print the PJL copies, the PCL XL pages their PageCopies 1 of EndPage
  summary: { copies: [2, 1], settings: { copies: 2 } },
  pageDetails: [
    { number: 1, language: 'pcl5' },
    { number: 2, language: 'pclxl' },
    { number: 3, language: 'pclxl' },
    { number: 4, language: 'pcl5' },
  ],
  pixels: [
    // PCL 5 units are 300 per inch, device dots 600: the rectangles are 1200 dots wide
    { page: 1, x: 700, y: 1200, rgb: [0, 0, 0] },
    { page: 2, x: 1200, y: 500, rgb: [0, 0, 0] },
    { page: 2, x: 700, y: 1200, rgb: [255, 255, 255] },
    { page: 3, x: 1800, y: 500, rgb: [0, 0, 0] },
    { page: 4, x: 2700, y: 1200, rgb: [0, 0, 0] },
    { page: 4, x: 700, y: 1200, rgb: [255, 255, 255] },
  ],
};
