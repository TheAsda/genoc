// Compiled against the public package export by the CLI integration suite.
import { defineTransform, type Transform, type TransformDocument } from 'genoc/transform';

const identity = defineTransform((doc) => doc);
const draft: TransformDocument = identity({ openapi: '3.1.0' });

const repair = defineTransform(async (doc, { warn }) => {
  // @ts-expect-error The input has not been validated yet.
  doc.info.title.toUpperCase();
  // @ts-expect-error The document version has already been detected.
  doc.openapi = '3.0.3';
  // @ts-expect-error A request body may be a reference.
  void doc.paths?.['/upload']?.post?.requestBody?.content;
  // @ts-expect-error Warn takes a message.
  warn(42);
  return { ...doc, info: { title: 'Catalog', version: '1' } };
});

const pending: Promise<TransformDocument> = repair(draft, { warn() {} });
void pending;

const annotated: Transform = (doc) => doc;
defineTransform(annotated);

// @ts-expect-error An in-place edit also needs to return the document.
defineTransform(() => {});
// @ts-expect-error A replacement must still include the version.
defineTransform(async () => ({ paths: {} }));
