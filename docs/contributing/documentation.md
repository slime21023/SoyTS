# Write documentation and comments

English is the only language for documentation and code comments in this repository. Pages that are still in Chinese are being rewritten one topic at a time.

## Decide where it goes

| The reader wants to | Put it in |
| --- | --- |
| Try SoyTS for the first time | `README.md` |
| Get a specific task done | `docs/guides/`, one page per task |
| Look up an option, default, or error | TSDoc on the exported API |
| Understand how the parts fit together, or why | `docs/architecture.md` |
| See a complete service | `examples/` |
| Work on SoyTS itself | `docs/contributing/` |

State each fact in one place and link to it from the others. Create a page when you have content for it, not before.

## Write a page

1. Decide who the reader is and what they can do after reading.
2. Check every claim against the code and its tests. Don't translate the Chinese text sentence by sentence.
3. Write the page, then follow it yourself using nothing but the page. Fix whatever stopped you.

Follow the [Google developer documentation style guide](https://developers.google.com/style/highlights). The rules that matter most here:

- Address the reader as "you", and use the active voice and present tense.
- Start with what the reader gets, not with background.
- Use sentence case for headings. Start the heading of a task with a verb.
- Say what happens when something goes wrong, not only how to do it right.
- Make at least one example on each guide complete enough to compile.

## Describe the platforms

Bun and Node.js are the primary platforms. Cloudflare Workers is a secondary platform: it's kept working but doesn't get features of its own. Databases aren't a framework feature. Developers choose their own tools, so present database code as an example.

## Use one word for one thing

| Term | Meaning | Don't write |
| --- | --- | --- |
| route | A method, a path, and a handler | endpoint |
| handler | The function that returns a route's response | controller |
| step | Anything that runs before the handler | middleware |
| guard | A step that adds data to the context or rejects the request | filter |
| wrap | A step that runs code before and after the rest | interceptor |
| group | A path prefix and the steps that every route under it goes through | scope |
| service | The object that `service.ts` returns: app, port, parts, and jobs | |
| part | Something a service starts and stops, such as a database pool | component |
| job | A function that runs on a schedule | task, cron job |
| adapter | The package that connects an app to a platform | driver |

It's fine to use a word from the last column once to help readers coming from another framework.

## Write comments

On exported APIs, use TSDoc (`/** */`):

- Say what it does in the first sentence.
- Then add only what the type doesn't show: defaults, units, limits, and errors.
- Skip fields whose name and type already say everything.

Inside the code, use `//` to explain why the code is the way it is. Delete comments that repeat the code instead of translating them.
