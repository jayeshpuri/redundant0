# PII engine comparison

This compares the Python reference pipeline in `PII/` with the native
TypeScript engine in `pi-integration/arcee/`.

## What was compared

- **Python reference**
  - GLiNER `knowledgator/gliner-pii-base-v1.0` (PyTorch, fp32)
  - Presidio + spaCy `en_core_web_sm`
  - custom recognizers
  - entity resolver / sensitivity pass
- **TypeScript engine**
  - GLiNER `knowledgator/gliner-pii-base-v1.0` (quint8 ONNX)
  - `@lmoe/gliner-onnx` + `onnxruntime-node`
  - TypeScript rules for structured identifiers
  - no resolver sensitivity pass

Corpus: [`arcee/test/fixtures/comparison-corpus.jsonl`](./test/fixtures/comparison-corpus.jsonl)
— 26 cases covering names, organizations, locations, email, phone, cards,
IBAN, SSN, PAN/IFSC, UPI, bank accounts, crypto, medical, finance,
relationships, dates, IP/MAC, URLs, and duplicates.

Matching rule: same normalized category and either an exact span or
IoU ≥ 0.5.

Category aliases used only for matching:

```text
IBAN_CODE          -> FINANCIAL_INFORMATION
US_SSN             -> FINANCIAL_IDENTIFIER
IP_ADDRESS         -> NETWORK_ID
MAC_ADDRESS        -> NETWORK_ID
PERSONAL_LOCATION  -> LOCATION
```

## Span detection

| Metric | Value |
| --- | ---: |
| Python entities | 50 |
| TypeScript entities | 47 |
| Matched | 44 |
| Precision | 0.936 |
| Recall | 0.880 |
| F1 | 0.907 |

Per category:

```text
CREDIT_CARD              P=1.00 R=1.00 F1=1.00
CRYPTO_AMOUNT            P=1.00 R=1.00 F1=1.00
CRYPTO_WALLET_ADDRESS    P=1.00 R=1.00 F1=1.00
DATE_TIME                P=1.00 R=1.00 F1=1.00
EMAIL_ADDRESS            P=1.00 R=1.00 F1=1.00
FAMILY_INFORMATION       P=1.00 R=1.00 F1=1.00
FINANCIAL_AMOUNT         P=1.00 R=1.00 F1=1.00
FINANCIAL_IDENTIFIER     P=0.80 R=1.00 F1=0.89
FINANCIAL_INFORMATION    P=1.00 R=0.60 F1=0.75
LOCATION                 P=1.00 R=1.00 F1=1.00
MEDICAL_INFORMATION      P=1.00 R=1.00 F1=1.00
NETWORK_ID               P=0.50 R=1.00 F1=0.67
ORGANIZATION             P=1.00 R=0.50 F1=0.67
PERSON                   P=1.00 R=1.00 F1=1.00
PHONE_NUMBER             P=1.00 R=1.00 F1=1.00
URL                      P=0.00 R=0.00 F1=0.00
```

### Remaining mismatches

Python-only detections:

```text
IBAN, SSN, UPI, MAC       -> ORGANIZATION (acronym false positives)
00:1A:2B:3C:4D:5E          -> FINANCIAL_INFORMATION
abc123                     -> FINANCIAL_INFORMATION (from a URL)
```

TypeScript-only detections:

```text
123-45-6789                -> US_SSN
00:1A:2B:3C:4D:5E          -> MAC_ADDRESS
https://example.com/...    -> URL
```

So the raw precision/recall numbers understate the TypeScript engine:
several Python-only entries are false positives, while the TypeScript-only
entries are structured identifiers Python missed or misclassified.

## Anonymization behavior

The two pipelines also differ in **what they consider sensitive**.

| Mode | Python redacted values | TypeScript redacted values | Exact raw-value set matches |
| --- | ---: | ---: | ---: |
| Input mode (`force_sensitive=false`) | 27 | 46 | 13 / 26 cases |
| Tool-result mode (`force_sensitive=true`) | 49 | 46 | 20 / 26 cases |

The gap is the Python resolver. It leaves public organizations, locations,
and some medical/financial context unredacted in input mode. The TypeScript
engine currently redacts every detected span, so it over-redacts those
entities rather than under-redacting them.

Examples TypeScript redacts in input mode but Python does not:

```text
Acme Corp
Seattle
diabetes
metformin
₹12,00,000
credit score 750
$2,000
```

Examples Python detects but TypeScript does not:

```text
IBAN / SSN / UPI / MAC as ORGANIZATION   # acronym false positives
```

## Performance

Per case, excluding model load:

| Engine | Average | Median |
| --- | ---: | ---: |
| Python reference | 485.9 ms | 458.1 ms |
| TypeScript ONNX | 27.3 ms | 25.0 ms |

The TypeScript engine is about **18× faster** on this corpus.

Model size:

```text
Python PyTorch GLiNER   644 MB
TypeScript quint8 ONNX  188 MB
```

## Known differences

1. **No resolver sensitivity pass in TypeScript.** This is the largest
   behavioral difference. Python suppresses some public/low-sensitivity spans;
   TypeScript redacts everything it detects.
2. **Presidio is replaced by rules.** Email, phone, card, IBAN, SSN, PAN,
   IFSC, UPI, bank account, currency, IP/MAC, URL, and dates are covered by
   TypeScript rules. More obscure Presidio recognizers may still be missing.
3. **GLiNER quantization.** The TypeScript engine uses the quint8 ONNX
   export, so scores and occasional boundary decisions differ from fp32
   PyTorch.
4. **Label query strategy.** Python queries GLiNER per label group. TypeScript
   queries all labels in one call and applies the finance threshold afterward.
   This is faster but can affect zero-shot label competition.
5. **Category names.** TypeScript uses `IBAN_CODE`, `US_SSN`, `MAC_ADDRESS`,
   and `URL`; Python folds several into `FINANCIAL_IDENTIFIER` /
   `FINANCIAL_INFORMATION`.
6. **Phone prefix.** In the mixed case, Python keeps `+1 415-555-1234`;
   TypeScript currently records `1 415-555-1234`.

## Bottom line

The native TypeScript engine is close on span detection (F1 ≈ 0.91 against
the Python reference), substantially faster, and better on several structured
identifiers that Python misses. Its main regression is **over-redaction in
input mode** because the Python resolver’s sensitivity logic has not been
ported yet.
