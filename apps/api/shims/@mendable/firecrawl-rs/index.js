// Shim for @mendable/firecrawl-rs native module
// All functions throw errors to trigger fallback implementations in the codebase

const notAvailable = (name) => {
  const err = new Error(`Native module @mendable/firecrawl-rs not available: ${name}`);
  err.code = 'NATIVE_MODULE_NOT_AVAILABLE';
  throw err;
};

const asyncNotAvailable = (name) => async () => notAvailable(name);

// HTML functions
export const extractLinks = asyncNotAvailable('extractLinks');
export const extractBaseHref = asyncNotAvailable('extractBaseHref');
export const extractMetadata = asyncNotAvailable('extractMetadata');
export const extractImages = asyncNotAvailable('extractImages');
export const extractAttributes = asyncNotAvailable('extractAttributes');
export const transformHtml = asyncNotAvailable('transformHtml');
export const getInnerJson = asyncNotAvailable('getInnerJson');
export const postProcessMarkdown = asyncNotAvailable('postProcessMarkdown');

// Crawler functions
export const filterLinks = asyncNotAvailable('filterLinks');
export const filterUrl = asyncNotAvailable('filterUrl');
export const parseSitemapXml = asyncNotAvailable('parseSitemapXml');
export const processSitemap = asyncNotAvailable('processSitemap');

// PDF functions
export const getPdfMetadata = asyncNotAvailable('getPdfMetadata');

// Document converter
export class DocumentConverter {
  constructor() {
    notAvailable('DocumentConverter');
  }
}

export const DocumentType = {
  Docx: 'docx',
  Xlsx: 'xlsx',
  Odt: 'odt',
  Rtf: 'rtf',
};

// Engpicker functions
export const computeEngpickerVerdict = asyncNotAvailable('computeEngpickerVerdict');

// Types (for TypeScript compatibility)
export const PdfMetadata = {};
export const TransformHtmlOptions = {};
export const FilterLinksCall = {};
export const FilterLinksResult = {};
export const FilterUrlCall = {};
export const FilterUrlResult = {};
export const EngpickerUrlResult = {};
