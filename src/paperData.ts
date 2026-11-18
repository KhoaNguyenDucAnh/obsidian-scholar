import {
	ARXIV_BIBTEX_API,
	ARXIV_REST_API,
	ARXIV_URL_SUFFIX_ON_S2,
	ACL_ANTHOLOGY_URL_SUFFIX_ON_S2,
	OPENREVIEW_REST_API,
	OPENREVIEW_REST_API_V1,
	SEMANTIC_SCHOLAR_FIELDS,
	SEMANTIC_SCHOLAR_API,
	SEMANTIC_SCHOLAR_SEARCH_API,
	SEMANTIC_SCHOLAR_REFERENCE_SEARCH_FIELDS,
} from "./constants";
import type { RequestUrlParam } from "obsidian";
import { request } from "obsidian";
import { trimString } from "./utility";
import { backOff } from "exponential-backoff";
import { Notice } from "obsidian";

export interface StructuredPaperData {
	title: string;
	authors: string[];
	abstract: string;
	url?: string;
	venue?: string;
	publicationDate?: string;
	tags?: string[];
	bibtex?: string;
	pdfPath?: string;
	pdfUrl?: string | null;
	citekey?: string | null;
	openreview?: string | null;
}

export interface PaperLibraryCheckResult {
	isInLibrary: boolean;
	filePath?: string;
	paperData?: StructuredPaperData;
}

export interface PaperLibrarySearchParams {
	url?: string;
	title?: string;
	citekey?: string;
	bibstring?: string;
}

function getIdentifierFromUrl(url: string): string {
	//if url ends in / remove it
	if (url.endsWith("/")) url = url.slice(0, -1);
	return url.split("/").slice(-1)[0];
}

async function makeRequestWithRetry(url: string, apiKey?: string): Promise<string> {
	const makeRequest = async () => {
		const requestOptions: RequestUrlParam = {
			url: url,
			headers: apiKey && apiKey !== "" ? {'x-api-key': apiKey} : {},
		};
		const response = await request(requestOptions);
		return response;
	};

	return backOff(makeRequest, {
		startingDelay: 1000, // b/c the default is 1000ms according to the semanticscholar API
		numOfAttempts: 5,
		retry: (e: unknown) => {
			console.log(e);
			const message = e instanceof Error ? e.message : String(e);
			if (message.includes("429")) {
				new Notice("Rate limit exceeded. Trying again.");
				return true;
			} else if (message.includes("404")) {
				if (url.toLowerCase().includes("semanticscholar")) {
					new Notice("The paper cannot be found on SemanticScholar. Stop trying.");
				}
				return false;
			} else {
				return true;
			}
		},
	});
}

  
export type PaperUrlSource = "arxiv" | "openreview" | "semantic-scholar";

export function getPaperUrlSource(url: string): PaperUrlSource {
	const normalizedUrl = url.toLowerCase();
	if (normalizedUrl.includes("arxiv.org")) {
		return "arxiv";
	}
	if (normalizedUrl.includes("openreview.net")) {
		return "openreview";
	}
	return "semantic-scholar";
}

export function getCiteKeyFromBibtex(bibtex: string) {
	const match = bibtex.match(/@.*\{([^,]+)/);
	return match ? match[1].trim() : null;
}

export async function fetchArxivBibtex(arxivId: string) {
	const bibtex = await makeRequestWithRetry(ARXIV_BIBTEX_API + arxivId);
	return bibtex;
}

export async function fetchArxivPaperDataFromUrl(
	url: string
): Promise<StructuredPaperData> {
	const arxivId = getIdentifierFromUrl(url);
	const arxivData = await makeRequestWithRetry(ARXIV_REST_API + arxivId);

	const parser = new DOMParser();
	const xmlDoc = parser.parseFromString(arxivData, "text/xml");

	let title = xmlDoc.getElementsByTagName("title")[1].textContent;
	const abstract = xmlDoc.getElementsByTagName("summary")[0].textContent;
	const authorsSource = xmlDoc.getElementsByTagName("author");

	const authors: string[] = [];
	for (let i = 0; i < authorsSource.length; i++) {
		authors.push(
			authorsSource[i].getElementsByTagName("name")[0]
				.textContent as string
		);
	}
	let date = xmlDoc.getElementsByTagName("published")[0].textContent;
	if (date) date = date.split("T")[0]; //make the date human-friendly

	if (title == null) title = "undefined";

	const pdfUrl = xmlDoc
		.querySelector('link[title="pdf"]')
		?.getAttribute("href");

	const bibtex = await fetchArxivBibtex(arxivId);

	return {
		title: trimString(title),
		authors: authors,
		url: trimString(url),
		publicationDate: trimString(date),
		abstract: trimString(abstract),
		pdfUrl: pdfUrl,
		bibtex: bibtex,
		citekey: getCiteKeyFromBibtex(bibtex),
	};
}

interface S2Paper {
	title?: string | null;
	abstract?: string | null;
	authors?: Array<{ name?: string | null }> | null;
	venue?: string | null;
	year?: number | string | null;
	publicationDate?: string | null;
	url?: string | null;
	isOpenAccess?: boolean | null;
	openAccessPdf?: { url?: string | null } | null;
	externalIds?: {
		ArXiv?: string | null;
		ACL?: string | null;
		"ACL]"?: string | null;
	} | null;
	citationStyles?: { bibtex?: string | null } | null;
}

function isS2Paper(value: unknown): value is S2Paper {
	return typeof value === "object" && value !== null;
}

function parseS2paperData(json: S2Paper): StructuredPaperData {
	let title = json.title;
	const abstract = json.abstract;

	const authors = json.authors
		? json.authors.map((author) => author.name ?? "")
		: [];

	let venue = "";
	if (json.venue != null && json.venue != "")
		venue = json.venue + " " + String(json.year);

	const publicationDate = json.publicationDate;

	if (title == null) title = "undefined";

	let paperUrl = json.url;
	let pdfUrl = "";
	if (
		json.isOpenAccess &&
		json.isOpenAccess === true &&
		json.openAccessPdf
	) {
		pdfUrl = json.openAccessPdf.url ?? "";
	}
	if (json.externalIds && json.externalIds.ArXiv) {
		paperUrl = "https://arxiv.org/abs/" + json.externalIds.ArXiv;
		pdfUrl = "https://arxiv.org/pdf/" + json.externalIds.ArXiv;
	}
	if (json.externalIds && json.externalIds["ACL]"]) {
		paperUrl = "https://aclanthology.org/" + json.externalIds.ACL;
		let aclPdfUrl = paperUrl;
		if (aclPdfUrl.endsWith("/")) {
			aclPdfUrl = paperUrl.slice(0, -1);
		}
		aclPdfUrl = aclPdfUrl + ".pdf";
	}

	const bibtex = json.citationStyles?.bibtex
		? json.citationStyles.bibtex
		: "";

	return {
		title: trimString(title),
		authors: authors,
		venue: trimString(venue),
		url: paperUrl ?? undefined,
		publicationDate: trimString(publicationDate ?? ""),
		abstract: trimString(abstract ?? ""),
		pdfUrl: pdfUrl,
		bibtex: bibtex,
		citekey: getCiteKeyFromBibtex(bibtex),
	};
}

export async function fetchSemanticScholarPaperDataFromUrl(
	url: string,
	apiKey?: string,
	maxRetryCount = 3,
	retryDelay = 2000,
): Promise<StructuredPaperData> {
	let s2Id = getIdentifierFromUrl(url);

	if (url.toLowerCase().includes("arxiv")) {
		s2Id = ARXIV_URL_SUFFIX_ON_S2 + s2Id.split("v")[0];
	} else if (url.toLowerCase().includes("aclanthology")) {
		s2Id = ACL_ANTHOLOGY_URL_SUFFIX_ON_S2 + s2Id;
	} else if (url.toLowerCase().includes("semanticscholar")) {
		// Do nothing
	} else {
		console.log("Invalid url: " + url);
		throw new Error("Invalid url: " + url);
	}

	const s2Data = await makeRequestWithRetry(SEMANTIC_SCHOLAR_API + s2Id + "?" + SEMANTIC_SCHOLAR_FIELDS, apiKey);

	const json: unknown = JSON.parse(s2Data);

	if (
		typeof json === "object" &&
		json !== null &&
		"error" in json &&
		json.error != null
	) {
		throw new Error(String(json.error));
	}
	if (!isS2Paper(json)) {
		throw new Error("Invalid paper data");
	}
	return parseS2paperData(json);
}

export async function searchSemanticScholar(
	query: string,
	apiKey?: string
): Promise<StructuredPaperData[]> {
	const requestUrl =
		SEMANTIC_SCHOLAR_SEARCH_API +
		encodeURIComponent(query) +
		"&" +
		SEMANTIC_SCHOLAR_FIELDS;

	// console.log(requestUrl);

	const s2Data = await makeRequestWithRetry(requestUrl, apiKey);
	// console.log(s2Data);

	const json: unknown = JSON.parse(s2Data);

	if (typeof json !== "object" || json === null) {
		throw new Error("No data returned");
	}
	if ("error" in json && json.error != null) {
		throw new Error(String(json.error));
	}

	const data = "data" in json ? json.data : undefined;
	const total = "total" in json ? json.total : undefined;
	if (!Array.isArray(data) || data.length === 0 || total === 0) {
		throw new Error("No data returned");
	}

	return data.map((paper: unknown) => {
		if (!isS2Paper(paper)) {
			throw new Error("Invalid paper data");
		}
		return parseS2paperData(paper);
	});
}

export async function fetchSemanticScholarPaperReferences(
	url: string
): Promise<StructuredPaperData[]> {
	let s2Id = getIdentifierFromUrl(url);

	if (url.toLowerCase().includes("arxiv")) {
		s2Id = ARXIV_URL_SUFFIX_ON_S2 + s2Id.split("v")[0];
	} else if (url.toLowerCase().includes("aclanthology")) {
		s2Id = ACL_ANTHOLOGY_URL_SUFFIX_ON_S2 + s2Id;
	} else if (url.toLowerCase().includes("semanticscholar")) {
		// Do nothing
	} else {
		console.log("Invalid url: " + url);
		throw new Error("Invalid url: " + url);
	}

	const s2Data = await makeRequestWithRetry(
		SEMANTIC_SCHOLAR_API + s2Id + SEMANTIC_SCHOLAR_REFERENCE_SEARCH_FIELDS
	);

	const json: unknown = JSON.parse(s2Data);

	if (typeof json !== "object" || json === null) {
		throw new Error("No data returned");
	}
	if ("error" in json && json.error != null) {
		throw new Error(String(json.error));
	}

	const data = "data" in json ? json.data : undefined;
	const total = "total" in json ? json.total : undefined;
	if (!Array.isArray(data) || data.length === 0 || total === 0) {
		throw new Error("No data returned");
	}

	return data.map((entry: unknown) => {
		if (
			typeof entry !== "object" ||
			entry === null ||
			!("citedPaper" in entry) ||
			!isS2Paper(entry.citedPaper)
		) {
			throw new Error("Invalid reference data");
		}
		return parseS2paperData(entry.citedPaper);
	});
}

export function getOpenReviewIdFromUrl(url: string): string {
	try {
		const parsedUrl = new URL(url.startsWith("http") ? url : `https://${url}`);
		const idParam = parsedUrl.searchParams.get("id");
		if (idParam) {
			return idParam;
		}
		const noteIdParam = parsedUrl.searchParams.get("noteId");
		if (noteIdParam) {
			return noteIdParam;
		}
		// If not in query parameters, extract from pathname
		const pathParts = parsedUrl.pathname.split("/").filter(Boolean);
		if (pathParts.length > 0) {
			const lastPart = pathParts[pathParts.length - 1];
			return lastPart.replace(/\.pdf$/i, "");
		}
	} catch {
		const match = url.match(/[?&]id=([^&#]+)/);
		if (match) {
			return match[1];
		}
	}
	return getIdentifierFromUrl(url);
}

export function getOpenReviewForumUrl(
	url: string | null | undefined
): string {
	if (!url || !url.toLowerCase().includes("openreview.net")) {
		return "";
	}
	const id = getOpenReviewIdFromUrl(url);
	return id ? `https://openreview.net/forum?id=${id}` : "";
}

export function getOpenReviewFieldValue(field: unknown): unknown {
	if (field === null || field === undefined) {
		return "";
	}
	if (typeof field === "object" && !Array.isArray(field) && "value" in field) {
		return field.value;
	}
	return field;
}

interface OpenReviewNote {
	content?: Record<string, unknown>;
	forum?: string;
	pdate?: number;
	cdate?: number;
	mdate?: number;
}

interface OpenReviewApiResponse {
	notes?: OpenReviewNote[];
	note?: OpenReviewNote;
}

function isOpenReviewNote(value: unknown): value is OpenReviewNote {
	return typeof value === "object" && value !== null;
}

function isOpenReviewApiResponse(
	value: unknown
): value is OpenReviewApiResponse {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	if ("notes" in value && value.notes !== undefined) {
		if (!Array.isArray(value.notes)) {
			return false;
		}
		if (!value.notes.every(isOpenReviewNote)) {
			return false;
		}
	}
	if (
		"note" in value &&
		value.note !== undefined &&
		!isOpenReviewNote(value.note)
	) {
		return false;
	}
	return true;
}

export function generateOpenReviewBibtex(paperData: {
	title: string;
	authors: string[];
	venue?: string;
	year?: string;
	url?: string;
	id?: string;
}): string {
	const firstAuthor = paperData.authors.length > 0 && paperData.authors[0]
		? paperData.authors[0].trim().split(" ").slice(-1)[0].replace(/[^a-zA-Z0-9]/g, "").toLowerCase()
		: "unknown";
	const year = paperData.year || new Date().getFullYear().toString();
	const firstTitleWord = paperData.title
		? paperData.title.trim().split(" ")[0].replace(/[^a-zA-Z0-9]/g, "").toLowerCase()
		: "paper";
	const citekey = `${firstAuthor}${year}${firstTitleWord}`;
	const authorsStr = paperData.authors.join(" and ");
	const venueLine = paperData.venue ? `\n  booktitle={${paperData.venue}},` : "";
	const yearLine = year ? `\n  year={${year}},` : "";
	const urlLine = paperData.url ? `\n  url={${paperData.url}}` : "";

	return `@misc{${citekey},
  title={${paperData.title}},
  author={${authorsStr}},${venueLine}${yearLine}${urlLine}
}`;
}

export function parseOpenReviewPaperData(
	note: OpenReviewNote,
	openReviewId: string
): StructuredPaperData {
	const content: Record<string, unknown> = note.content || {};

	const rawTitle = getOpenReviewFieldValue(content.title);
	const title = typeof rawTitle === "string" ? rawTitle : "undefined";

	const rawAbstract = getOpenReviewFieldValue(content.abstract);
	const abstract = typeof rawAbstract === "string" ? rawAbstract : "";

	const rawAuthors = getOpenReviewFieldValue(content.authors);
	let authors: string[] = [];
	if (Array.isArray(rawAuthors)) {
		authors = rawAuthors
			.map((author: unknown) => trimString(String(author)))
			.filter(Boolean);
	} else if (typeof rawAuthors === "string" && rawAuthors.length > 0) {
		authors = rawAuthors.split(",").map((a: string) => trimString(a)).filter(Boolean);
	}

	const rawVenue =
		getOpenReviewFieldValue(content.venue) ||
		getOpenReviewFieldValue(content.venueid) ||
		"";
	const venue =
		typeof rawVenue === "string" ? rawVenue : String(rawVenue);

	// Publication date / Year
	let publicationDate = "";
	let year = "";
	const venueYear = getOpenReviewFieldValue(content.year);
	const rawDate: unknown =
		note.pdate ||
		getOpenReviewFieldValue(content.pdate) ||
		getOpenReviewFieldValue(content.publicationDate) ||
		(venueYear ? String(venueYear) : "") ||
		note.cdate ||
		getOpenReviewFieldValue(content.cdate) ||
		note.mdate;

	if (typeof rawDate === "number") {
		const timestamp = rawDate > 1e11 ? rawDate : rawDate * 1000;
		const dateObj = new Date(timestamp);
		if (!isNaN(dateObj.getTime())) {
			publicationDate = dateObj.toISOString().split("T")[0];
			year = dateObj.getUTCFullYear().toString();
		}
	} else if (typeof rawDate === "string" && rawDate) {
		publicationDate = rawDate.split("T")[0];
		const yearMatch = rawDate.match(/\b(19|20)\d{2}\b/);
		if (yearMatch) year = yearMatch[0];
	}

	// PDF URL
	const rawPdf = getOpenReviewFieldValue(content.pdf);
	let pdfUrl = "";
	if (typeof rawPdf === "string" && rawPdf.length > 0) {
		if (rawPdf.startsWith("http://") || rawPdf.startsWith("https://")) {
			pdfUrl = rawPdf;
		} else if (rawPdf.startsWith("/")) {
			pdfUrl = `https://openreview.net${rawPdf}`;
		} else {
			pdfUrl = `https://openreview.net/${rawPdf}`;
		}
	}

	// Paper URL
	const forumId = note.forum || openReviewId;
	const paperUrl = `https://openreview.net/forum?id=${forumId}`;

	// BibTeX
	const rawBibtex = getOpenReviewFieldValue(content._bibtex);
	let bibtex = typeof rawBibtex === "string" ? rawBibtex.trim() : "";

	if (!bibtex) {
		bibtex = generateOpenReviewBibtex({
			title: title,
			authors: authors,
			venue: venue,
			year: year,
			url: paperUrl,
			id: openReviewId,
		});
	}

	const citekey = getCiteKeyFromBibtex(bibtex);

	return {
		title: trimString(title),
		authors: authors,
		venue: trimString(venue),
		url: paperUrl,
		publicationDate: trimString(publicationDate),
		abstract: trimString(abstract),
		pdfUrl: pdfUrl,
		bibtex: bibtex,
		citekey: citekey,
		openreview: paperUrl,
	};
}

export async function fetchOpenReviewPaperDataFromUrl(
	url: string
): Promise<StructuredPaperData> {
	const openReviewId = getOpenReviewIdFromUrl(url);

	// Try API v2 first
	try {
		const v2Response = await makeRequestWithRetry(
			OPENREVIEW_REST_API + openReviewId
		);
		const v2Json: unknown = JSON.parse(v2Response);
		if (isOpenReviewApiResponse(v2Json)) {
			if (v2Json.notes && v2Json.notes.length > 0) {
				return parseOpenReviewPaperData(v2Json.notes[0], openReviewId);
			}
			if (v2Json.note) {
				return parseOpenReviewPaperData(v2Json.note, openReviewId);
			}
		}
	} catch (e) {
		console.log("OpenReview API v2 failed, attempting v1:", e);
	}

	// Fallback to API v1
	try {
		const v1Response = await makeRequestWithRetry(
			OPENREVIEW_REST_API_V1 + openReviewId
		);
		const v1Json: unknown = JSON.parse(v1Response);
		if (isOpenReviewApiResponse(v1Json)) {
			if (v1Json.notes && v1Json.notes.length > 0) {
				return parseOpenReviewPaperData(v1Json.notes[0], openReviewId);
			}
			if (v1Json.note) {
				return parseOpenReviewPaperData(v1Json.note, openReviewId);
			}
		}
	} catch (e) {
		console.log("OpenReview API v1 failed:", e);
	}

	throw new Error(`OpenReview paper not found for ID: ${openReviewId}`);
}

