import { describe, expect, it } from "vitest";

import {
	getOpenReviewForumUrl,
	getOpenReviewIdFromUrl,
	getPaperUrlSource,
	parseOpenReviewPaperData,
} from "../src/paperData";

describe("OpenReview URL handling", () => {
	it("preserves mixed-case OpenReview IDs", () => {
		expect(
			getOpenReviewIdFromUrl(
				"https://openreview.net/forum?id=AbC123xYz"
			)
		).toBe("AbC123xYz");
	});

	it("detects OpenReview URLs regardless of host casing", () => {
		expect(
			getPaperUrlSource("https://OPENREVIEW.NET/forum?id=AbC123xYz")
		).toBe("openreview");
	});

	it("builds the canonical forum URL from forum and PDF URLs", () => {
		expect(
			getOpenReviewForumUrl(
				"https://openreview.net/forum?id=AbC123xYz"
			)
		).toBe("https://openreview.net/forum?id=AbC123xYz");
		expect(
			getOpenReviewForumUrl(
				"https://openreview.net/pdf?id=AbC123xYz"
			)
		).toBe("https://openreview.net/forum?id=AbC123xYz");
	});

	it("returns an empty string for non-OpenReview URLs", () => {
		expect(
			getOpenReviewForumUrl("https://arxiv.org/abs/1234.5678")
		).toBe("");
		expect(getOpenReviewForumUrl(null)).toBe("");
	});
});

describe("OpenReview metadata", () => {
	it("trims the citation key from multiline BibTeX", () => {
		const paperData = parseOpenReviewPaperData(
			{
				forum: "QvN5FZ3tNW",
				content: {
					title: {
						value: "Which Coauthor Should I Nominate?",
					},
					authors: {
						value: ["Zhao Song", "Song Yue"],
					},
					_bibtex: {
						value: "@misc{\nsong2025which,\ntitle={Which Coauthor Should I Nominate?},\nyear={2025}\n}",
					},
				},
			},
			"QvN5FZ3tNW"
		);

		expect(paperData.citekey).toBe("song2025which");
		expect(paperData.openreview).toBe(
			"https://openreview.net/forum?id=QvN5FZ3tNW"
		);
	});

	it.each([
		{ publicationDate: { value: "2025-05-01" }, year: { value: 2025 } },
		{ pdate: { value: Date.UTC(2025, 4, 1) } },
	])("prefers explicit publication dates over note timestamps: %j", (publication) => {
		const paper = parseOpenReviewPaperData({
			cdate: Date.UTC(2024, 9, 1),
			mdate: Date.UTC(2026, 0, 1),
			content: { title: "Example", ...publication },
		}, "AbC123");
		expect(paper.publicationDate).toBe("2025-05-01");
		expect(paper.bibtex).toContain("year={2025}");
	});

	it.each([2025, { value: "2025" }])(
		"uses the explicit publication year when no publication date exists: %j",
		(year) => {
			const paper = parseOpenReviewPaperData({
				cdate: Date.UTC(2024, 9, 1),
				content: { title: "Example", year },
			}, "AbC123");
			expect(paper.publicationDate).toBe("2025");
			expect(paper.bibtex).toContain("year={2025}");
		}
	);

	it("retains the note-date fallback when publication metadata is missing", () => {
		const paper = parseOpenReviewPaperData({
			cdate: Date.UTC(2024, 9, 1),
			content: { title: "Example" },
		}, "AbC123");
		expect(paper.publicationDate).toBe("2024-10-01");
		expect(paper.bibtex).toContain("year={2024}");
	});

	it.each([
		{ pdf: "/pdf?id=AbC123", expected: "https://openreview.net/pdf?id=AbC123" },
		{ pdf: { value: "https://example.org/paper.pdf" }, expected: "https://example.org/paper.pdf" },
		{ pdf: undefined, expected: "" },
		{ pdf: { value: "" }, expected: "" },
	])("uses only explicitly available PDF URLs: %j", ({ pdf, expected }) => {
		const paper = parseOpenReviewPaperData({
			content: { title: "Example", pdf },
		}, "AbC123");
		expect(paper.pdfUrl).toBe(expected);
	});
});
