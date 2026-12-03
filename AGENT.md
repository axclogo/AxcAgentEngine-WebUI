## 1. Code Quality

Remember: code is liability, functionality is value. Do not introduce junk, temporary, legacy, dead, or duplicated code.

Code should stay as concise as possible without sacrificing readability, extensibility, or robustness. Do not trade clear structure for fewer lines, and do not add abstractions that do not remove real complexity.

Code comments must be bilingual in English and Chinese. Comments should explain design intent, boundaries, complex logic, or non-obvious behavior only. Do not add empty comments that merely restate the code.

### Python Coding Standard

- Keep code compact. Use one blank line between methods and one blank line between classes. Keep lines at or below 120 characters. Use Tab indentation.
- Exception: Python in this repository (WebUI) keeps 4-space indentation; Tab is not required.
- Keep comments short and single-line, using `"""Concise description"""`. Put inline comments at the end of the code line.
- Naming: variables and functions use lower_snake_case, classes use PascalCase, constants use UPPER_CASE, and private members use a single leading underscore.
- Import order: standard library, third-party libraries, local modules. Separate groups with one blank line.
- Functions must stay within 50 lines, accept no more than 5 parameters, and catch specific exception types.
- Prefer f-strings. Use direct boolean checks such as `if items:` instead of redundant comparisons.

## 2. Failure Policy

Do not add any fallback, degradation, silent skip, or forced continuation for fatal configuration errors, runtime errors, or workflow errors.

Invalid configuration must fail directly. Missing resources must fail directly. Plugin load failures must fail directly. Missing plugin dependencies must fail directly. Plugin hook failures must fail directly.

The engine must not pay for any host misuse. Do not hide host errors through fallbacks, compatibility with invalid patterns, or automatic correction of invalid input. If the host uses the engine incorrectly, fail or raise directly.

Explicit, user-visible, semantically clear strategies are allowed, such as a user-configured fallback model, a tool retry policy, or a deliberate retrieval ranking/recall strategy. They must not hide configuration errors or fatal runtime failures.

After an error is reported, first verify whether it is a real bug. Once confirmed, the fix must include matching tests that cover the reproduction path and the corrected behavior.

## 3. Module Boundaries

Every engine module must have a clear responsibility boundary. Do not mix host, engine, plugin, and Agent YAML responsibilities.

The engine is responsible for requesting required runtime resources from the host and injecting them through explicit instance-level entry points. The engine must not fake external resources or secretly replace missing resources with other implementations.

Plugins are for enhancing Agent capability. A plugin may organize tools, context, policies, retrieval flow, or runtime enhancement, but it must not absorb host resource management, model configuration, or persistence infrastructure responsibilities.

Agent YAML is only for declaring configuration parameters. YAML must not carry runtime objects, host resource instances, or fake resource injection through overrides or string paths.

Official built-in plugins must stay lightweight with clear boundaries. They must not embed bulky modules such as network requests, model key management, or external service clients. Third-party host plugins may choose to integrate those capabilities, but must not push that boundary back into official plugins.
