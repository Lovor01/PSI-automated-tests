#!/usr/bin/env node
/**
 * Google PageSpeed Insights batch runner
 *
 * Usage:
 *   node psi-batch.js <runs> [strategy] --urls=<url1,url2,...> [--key=YOUR_API_KEY]
 *
 * Arguments:
 *   runs         Number of times to test each URL (required)
 *   strategy     "mobile" | "desktop" | "both"  (default: both)
 *   --urls       Comma-separated list of URLs to test (default: staging3 + staging4)
 *   --key        PSI API key (or set env var PSI_API_KEY)
 *
 * Examples:
 *   node psi-batch.js 5
 *   node psi-batch.js 3 mobile --key=AIza...
 *   node psi-batch.js 10 desktop --urls=https://example.com/,https://other.com/
 *   node psi-batch.js 5 both --urls=https://example.com/ --key=AIza...
 *   PSI_API_KEY=AIza... node psi-batch.js 10 desktop
 *
 * Results are written to: psi-results-<timestamp>.json + psi-results-<timestamp>.csv
 */

const https = require('https');
const fs = require('fs');

// ─── Config ──────────────────────────────────────────────────────────────────

const DEFAULT_URLS = [
	'https://your-url-1/',
	'https://your-url-2/',
];

const PSI_ENDPOINT =
	'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

/** Milliseconds to wait between API calls to avoid rate limiting */
const DELAY_MS = 2000;

// ─── Arg parsing ─────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

const runs = parseInt(args[0], 10);
if (!runs || runs < 1) {
	console.error(
		'Error: first argument must be a positive integer (number of runs).',
	);
	console.error(
		'Usage: node psi-batch.js <runs> [mobile|desktop|both] [--urls=url1,url2] [--key=...]',
	);
	process.exit(1);
}

const strategyArg =
	args[1] && !args[1].startsWith('--') ? args[1].toLowerCase() : 'both';
const validStrategies = ['mobile', 'desktop', 'both'];
if (!validStrategies.includes(strategyArg)) {
	console.error(
		`Error: strategy must be one of: ${validStrategies.join(', ')}`,
	);
	process.exit(1);
}
const strategies =
	strategyArg === 'both' ? ['mobile', 'desktop'] : [strategyArg];

const urlsArg = args.find(a => a.startsWith('--urls='));
const URLS = urlsArg
	? urlsArg
			.split('=')
			.slice(1)
			.join('=')
			.split(',')
			.map(u => u.trim())
			.filter(Boolean)
	: DEFAULT_URLS;

if (URLS.length === 0) {
	console.error('Error: --urls must contain at least one URL.');
	process.exit(1);
}

const keyArg = args.find(a => a.startsWith('--key='));
const apiKey =
	(keyArg ? keyArg.split('=').slice(1).join('=') : '') ||
	process.env.PSI_API_KEY ||
	'';

if (!apiKey) {
	console.warn(
		'Warning: no API key provided. Requests will use the free unauthenticated quota (may be rate-limited).\n' +
			'Pass --key=YOUR_KEY or set the PSI_API_KEY environment variable.\n',
	);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sleep(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function fetchJson(url) {
	return new Promise((resolve, reject) => {
		https
			.get(url, res => {
				let body = '';
				res.on('data', chunk => (body += chunk));
				res.on('end', () => {
					try {
						resolve({ status: res.statusCode, data: JSON.parse(body) });
					} catch (e) {
						reject(
							new Error(
								`JSON parse error: ${e.message}\nBody: ${body.slice(0, 200)}`,
							),
						);
					}
				});
			})
			.on('error', reject);
	});
}

function buildPsiUrl(pageUrl, strategy) {
	// category must be repeated as separate query params — the API rejects comma-joined values
	const params = new URLSearchParams({
		url: pageUrl,
		strategy: strategy.toUpperCase(),
	});
	for (const cat of [
		'performance',
		'accessibility',
		'best-practices',
		'seo',
	]) {
		params.append('category', cat);
	}
	if (apiKey) params.append('key', apiKey);
	return `${PSI_ENDPOINT}?${params.toString()}`;
}

/**
 * Extract a flat summary from a PSI response object.
 */
function extractSummary(data) {
	if (!data || !data.lighthouseResult) {
		return { error: data?.error?.message || 'Missing lighthouseResult' };
	}

	const cats = data.lighthouseResult.categories || {};
	const audits = data.lighthouseResult.audits || {};

	const score = key =>
		cats[key] ? Math.round((cats[key].score ?? 0) * 100) : null;

	const metric = key => {
		const a = audits[key];
		if (!a) return null;
		return { value: a.numericValue ?? null, display: a.displayValue ?? null };
	};

	return {
		performance: score('performance'),
		accessibility: score('accessibility'),
		bestPractices: score('best-practices'),
		seo: score('seo'),
		metrics: {
			FCP: metric('first-contentful-paint'),
			LCP: metric('largest-contentful-paint'),
			TBT: metric('total-blocking-time'),
			CLS: metric('cumulative-layout-shift'),
			SI: metric('speed-index'),
			TTI: metric('interactive'),
		},
	};
}

/**
 * Compute per-field averages across an array of summary objects (ignoring nulls / errors).
 */
function computeAverages(summaries) {
	const validSummaries = summaries.filter(s => !s.error);
	if (validSummaries.length === 0) return null;

	const avg = key => {
		const values = validSummaries.map(s => s[key]).filter(v => v !== null);
		return values.length
			? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
			: null;
	};

	const metricAvg = key => {
		const values = validSummaries
			.map(s => s.metrics?.[key]?.value)
			.filter(v => v !== null && v !== undefined);
		return values.length
			? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
			: null;
	};

	return {
		performance: avg('performance'),
		accessibility: avg('accessibility'),
		bestPractices: avg('bestPractices'),
		seo: avg('seo'),
		metrics: {
			FCP_ms: metricAvg('FCP'),
			LCP_ms: metricAvg('LCP'),
			TBT_ms: metricAvg('TBT'),
			CLS: (() => {
				const values = validSummaries
					.map(s => s.metrics?.CLS?.value)
					.filter(v => v !== null && v !== undefined);
				return values.length
					? parseFloat(
							(
								values.reduce((a, b) => a + b, 0) / values.length
							).toFixed(4),
						)
					: null;
			})(),
			SI_ms: metricAvg('SI'),
			TTI_ms: metricAvg('TTI'),
		},
		runsIncluded: validSummaries.length,
		runsErrored: summaries.length - validSummaries.length,
	};
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
	const startedAt = new Date().toISOString();
	const timestamp = startedAt
		.replace(/[:.]/g, '-')
		.replace('T', '_')
		.slice(0, 19);
	const outputFile = `psi-results-${timestamp}.json`;
	const csvFile = `psi-results-${timestamp}.csv`;

	console.log(`\nPSI Batch Runner`);
	console.log(`  URLs      : ${URLS.join(', ')}`);
	console.log(`  Runs      : ${runs}`);
	console.log(`  Strategy  : ${strategyArg}`);
	console.log(
		`  API key   : ${apiKey ? 'provided' : 'not provided (unauthenticated)'}`,
	);
	console.log(`  Output    : ${outputFile}`);
	console.log(`  Delay     : ${DELAY_MS} ms between requests\n`);

	const results = {
		meta: {
			startedAt,
			runs,
			strategies,
			urls: URLS,
			apiKeyProvided: !!apiKey,
		},
		runs: {},
		averages: {},
	};

	// Initialise structure
	for (const url of URLS) {
		results.runs[url] = {};
		results.averages[url] = {};
		for (const strategy of strategies) {
			results.runs[url][strategy] = [];
			results.averages[url][strategy] = null;
		}
	}

	let requestCount = 0;
	const totalRequests = runs * URLS.length * strategies.length;

	for (let run = 1; run <= runs; run++) {
		for (const strategy of strategies) {
			for (const url of URLS) {
				requestCount++;
				process.stdout.write(
					`[${requestCount}/${totalRequests}] run=${run} ${strategy.padEnd(7)} ${url} ... `,
				);

				const apiUrl = buildPsiUrl(url, strategy);
				let entry;

				try {
					const { status, data } = await fetchJson(apiUrl);
					const summary = extractSummary(data);

					entry = {
						run,
						strategy,
						url,
						fetchedAt: new Date().toISOString(),
						httpStatus: status,
						summary,
						// Store full raw response for deep analysis if needed
						raw: data,
					};

					if (summary.error) {
						console.log(`ERROR: ${summary.error}`);
					} else {
						console.log(
							`perf=${summary.performance ?? '?'} a11y=${summary.accessibility ?? '?'} bp=${summary.bestPractices ?? '?'} seo=${summary.seo ?? '?'}`,
						);
					}
				} catch (err) {
					entry = {
						run,
						strategy,
						url,
						fetchedAt: new Date().toISOString(),
						httpStatus: null,
						summary: { error: err.message },
						raw: null,
					};
					console.log(`FETCH ERROR: ${err.message}`);
				}

				results.runs[url][strategy].push(entry);

				// Write intermediate results after every request so data isn't lost on early exit
				fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));

				if (requestCount < totalRequests) {
					await sleep(DELAY_MS);
				}
			}
		}
	}

	// Compute and write averages
	for (const url of URLS) {
		for (const strategy of strategies) {
			results.averages[url][strategy] = computeAverages(
				results.runs[url][strategy].map(e => e.summary),
			);
		}
	}

	results.meta.finishedAt = new Date().toISOString();
	fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));

	// ── Write CSV ────────────────────────────────────────────────────────────
	const csvRows = ['url,strategy,run,performance'];
	for (const url of URLS) {
		for (const strategy of strategies) {
			for (const entry of results.runs[url][strategy]) {
				const perf = entry.summary?.performance ?? '';
				csvRows.push(`${url},${strategy},${entry.run},${perf}`);
			}
		}
	}
	fs.writeFileSync(csvFile, csvRows.join('\n'));

	// ── Print summary table ──────────────────────────────────────────────────
	console.log(
		'\n─── Averages ───────────────────────────────────────────────────',
	);
	for (const url of URLS) {
		for (const strategy of strategies) {
			const avg = results.averages[url][strategy];
			if (!avg) {
				console.log(`  ${url} [${strategy}]: no valid results`);
				continue;
			}
			console.log(`\n  ${url} [${strategy}]`);
			console.log(`    Performance   : ${avg.performance ?? '?'}`);
			console.log(`    Accessibility : ${avg.accessibility ?? '?'}`);
			console.log(`    Best Practices: ${avg.bestPractices ?? '?'}`);
			console.log(`    SEO           : ${avg.seo ?? '?'}`);
			console.log(`    FCP           : ${avg.metrics.FCP_ms ?? '?'} ms`);
			console.log(`    LCP           : ${avg.metrics.LCP_ms ?? '?'} ms`);
			console.log(`    TBT           : ${avg.metrics.TBT_ms ?? '?'} ms`);
			console.log(`    CLS           : ${avg.metrics.CLS ?? '?'}`);
			console.log(`    Speed Index   : ${avg.metrics.SI_ms ?? '?'} ms`);
			console.log(`    TTI           : ${avg.metrics.TTI_ms ?? '?'} ms`);
			console.log(
				`    Runs included : ${avg.runsIncluded} / ${runs} (${avg.runsErrored} errored)`,
			);
		}
	}
	console.log(`\nResults saved to: ${outputFile}`);
	console.log(`CSV saved to    : ${csvFile}\n`);
}

main().catch(err => {
	console.error('Fatal:', err);
	process.exit(1);
});
