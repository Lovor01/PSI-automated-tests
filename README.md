# Google PSI compare

A Node.js script which runs chosen number of runs and outputs detailed results in .json file and only performance scores in .csv

## Usage

```
node psi-batch.js <runs> [strategy] --urls=<url1,url2,...> [--key=YOUR_API_KEY]

 Arguments:
   runs         Number of times to test each URL (required)
   strategy     "mobile" | "desktop" | "both"  (default: both)
   --urls       Comma-separated list of URLs to test (default: staging3 + staging4)
   --key        PSI API key (or set env var PSI_API_KEY)

 Examples:
   node psi-batch.js 5
   node psi-batch.js 3 mobile --key=AIza...
   node psi-batch.js 10 desktop --urls=https://example.com/,https://other.com/
   node psi-batch.js 5 both --urls=https://example.com/,https://other.com/ --key=AIza...
   PSI_API_KEY=AIza... node psi-batch.js 10 desktop

 Results are written to: psi-results-<timestamp>.json + psi-results-<timestamp>.csv
```
