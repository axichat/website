#!/usr/bin/env python3
"""Export the policy articles to matching PDFs; requires reportlab and pymupdf.

Run with --check to verify the existing PDFs, or --render-dir PATH to also
render every generated page for visual review. HTML is the source of truth.
"""

import argparse
import html
import re
import unicodedata
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer


ROOT = Path(__file__).resolve().parent.parent
VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}


@dataclass
class Element:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)

    def text(self):
        return "".join(child.text() if isinstance(child, Element) else child for child in self.children)

    def with_class(self, name):
        if name in self.attrs.get("class", "").split():
            return self
        for child in self.children:
            if isinstance(child, Element):
                found = child.with_class(name)
                if found:
                    return found
        return None


class PolicyParser(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = Element("document")
        self.stack = [self.root]
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        element = Element(tag, dict(attrs))
        self.stack[-1].children.append(element)
        if tag not in VOID_TAGS:
            self.stack.append(element)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def normalized(text):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text)).strip()


def inline(element):
    parts = []
    for child in element.children:
        if isinstance(child, str):
            parts.append(html.escape(child))
        elif child.tag == "a":
            parts.append('<link href="%s" color="#111111">%s</link>' %
                         (html.escape(child.attrs["href"].replace("%BASE_URL%", "https://axi.chat/"), quote=True), inline(child)))
        elif child.tag in {"strong", "b", "em", "i"}:
            tag = "b" if child.tag in {"strong", "b"} else "i"
            parts.append("<%s>%s</%s>" % (tag, inline(child), tag))
        else:
            parts.append(inline(child))
    return "".join(parts)


def read_article(route):
    paper = PolicyParser((ROOT / route / "index.html").read_text()).root.with_class("paper")
    if not paper:
        raise ValueError("Missing policy article: " + route)
    meta = [node for node in paper.with_class("meta").children if isinstance(node, Element)]
    blocks = []
    for node in paper.with_class("content").children:
        if not isinstance(node, Element):
            continue
        if node.tag in {"ul", "ol"}:
            blocks.extend(child for child in node.children if isinstance(child, Element) and child.tag == "li")
        elif node.tag in {"h2", "h3", "p"}:
            blocks.append(node)
        else:
            raise ValueError("Unsupported policy block: " + node.tag)
    return meta, blocks


def expected_text(meta, blocks):
    return normalized(" ".join(("- " if node.tag == "li" else "") + node.text() for node in meta + blocks))


def write_pdf(path, meta, blocks):
    title = normalized(meta[0].text())
    body = ParagraphStyle("Body", fontName="Helvetica", fontSize=10, leading=13.5,
                          spaceAfter=8, alignment=TA_LEFT, allowWidows=0, allowOrphans=0)
    styles = {
        "p": body,
        "li": ParagraphStyle("List", parent=body, leftIndent=12, firstLineIndent=-8, spaceAfter=5),
        "h2": ParagraphStyle("Section", parent=body, fontName="Helvetica-Bold", fontSize=12,
                             leading=16, spaceBefore=13, spaceAfter=7, keepWithNext=True),
        "h3": ParagraphStyle("Subsection", parent=body, fontName="Helvetica-Bold", fontSize=10.5,
                             leading=14, spaceBefore=8, spaceAfter=5, keepWithNext=True),
    }
    title_style = ParagraphStyle("Title", parent=body, fontName="Helvetica-Bold", fontSize=19,
                                 leading=24, spaceAfter=12, keepWithNext=True)
    meta_style = ParagraphStyle("Metadata", parent=body, fontSize=9, leading=13,
                                textColor=colors.HexColor("#52525b"), spaceAfter=3, keepWithNext=True)
    story = [Paragraph(inline(meta[0]), title_style)]
    story.extend(Paragraph(inline(node), meta_style) for node in meta[1:])
    story.append(Spacer(1, 12))
    story.extend(Paragraph(("- " if node.tag == "li" else "") + inline(node), styles[node.tag]) for node in blocks)

    def footer(canvas, document):
        canvas.saveState()
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(colors.HexColor("#52525b"))
        canvas.drawString(54, 27, title)
        canvas.drawRightString(letter[0] - 54, 27, str(document.page))
        canvas.restoreState()

    document = SimpleDocTemplate(str(path), pagesize=letter, leftMargin=54, rightMargin=54,
                                 topMargin=48, bottomMargin=54, title=title, author="Axichat LLC")
    document.build(story, onFirstPage=footer, onLaterPages=footer)


def verify_pdf(path, meta, blocks, render_dir):
    with pymupdf.open(path) as document:
        actual = normalized(" ".join(page.get_text(clip=pymupdf.Rect(0, 0, page.rect.width, page.rect.height - 44)) for page in document))
        expected = expected_text(meta, blocks)
        if actual != expected:
            index = next((i for i, (a, b) in enumerate(zip(actual, expected)) if a != b), min(len(actual), len(expected)))
            raise ValueError("%s: PDF differs from HTML near %r / %r" % (path.name, actual[max(0, index - 50):index + 120], expected[max(0, index - 50):index + 120]))
        if render_dir:
            render_dir.mkdir(parents=True, exist_ok=True)
            for index, page in enumerate(document, 1):
                page.get_pixmap(dpi=110).save(render_dir / (path.stem + "-%02d.png" % index))
        print("%s: %d pages; complete article text matches HTML." % (path.name, len(document)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify without rewriting PDFs")
    parser.add_argument("--render-dir", type=Path, help="Render all pages for visual review")
    args = parser.parse_args()
    for route, filename in [("terms", "axichat_terms.pdf"), ("privacy", "axichat_privacy.pdf")]:
        meta, blocks = read_article(route)
        path = ROOT / "public" / filename
        if not args.check:
            with TemporaryDirectory(prefix="axichat-policy-") as directory:
                pending = Path(directory) / filename
                write_pdf(pending, meta, blocks)
                verify_pdf(pending, meta, blocks, None)
                pending.replace(path)
        verify_pdf(path, meta, blocks, args.render_dir)


if __name__ == "__main__":
    main()
