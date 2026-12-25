# Goals

SoyTS is a backend framework for enterprise services, written in TypeScript and ESM. You write an app in ordinary TypeScript and assemble it explicitly in one place. Then you compile it to an executable with Bun, or run it on another platform that follows WinterTC.

The project is experimental. This page records direction and tradeoffs. The API and the implementation can both change.

## What SoyTS aims for

1. **Compile ahead of time with Bun.** The build knows all the code an executable needs. Nothing scans directories or loads modules at runtime.
2. **Build on WinterTC standards.** The core uses only standard Web APIs. Differences between Bun, Node.js, and Workers stay in their adapters, so an app doesn't change with the platform. Bun and Node.js are the primary platforms. Workers is secondary: it's only kept working.
3. **Define the core with interfaces.** The framework and apps describe what they need with ordinary TypeScript interfaces. Any object with the right shape works, so you can replace implementations.
4. **Be easy to read.** You assemble the app by hand in `app.ts`, where dependencies and startup order are visible. Mistakes show up in type checks or the build whenever possible.
5. **Find holes in access control before serving requests.** If a route could bypass the guard on a prefix, creating the app fails. Exceptions have to be marked. Route matching, path normalization, and this audit have a formal specification, and tests compare the implementation with it.
6. **Cover what enterprise apps need.** That includes validation, configuration, error handling, scheduled jobs, observability, safe defaults, and clean shutdown. To scale, add containers.

## Design principles

When there's a tradeoff, these decide:

- **Explicit over automatic.** A few more lines of assembly are better than hidden conventions or global state.
- **Ordinary TypeScript over framework syntax.** If functions, classes, and interfaces can express it, don't add a concept.
- **One way to do each thing.** Before adding a feature, check whether an existing interface can express it.
- **Build time over runtime.** Decide and check as early as possible.
- **Standards and existing tools.** For example, validation accepts any Standard Schema library instead of a syntax of its own.
- **Easy to test.** You can call functions directly and replace dependencies with fakes. Tests don't need a server.

## Relationship to egg.js

SoyTS takes core ideas from egg.js, such as unified configuration, lifecycle, and extensibility. It doesn't take its syntax, directory scanning, multi-process model, or Koa. Compatibility with existing egg.js apps or plugins isn't a goal.

## What SoyTS doesn't do

- It isn't a frontend or full-stack framework. It focuses on backend services.
- It has no ORM, validation library, or template engine of its own. Each app chooses and assembles them.
- It doesn't manage processes. A container runs one process, and the platform controls the number of replicas.
- It doesn't give up a portable core for features of a single platform.
