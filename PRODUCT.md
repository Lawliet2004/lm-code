# LM Code

<!-- impeccable:product-schema 1 -->

## Platform

web

React and TypeScript UI inside a Tauri 2 desktop application. Browser preview exposes the interface; native operations require the desktop app.

## Product Purpose

A desktop coding workspace that connects to ChatGPT and Antigravity accounts. A built-in agent supports API providers and local inference.

## Operating Context

Conversations belong to projects. Users choose a signed-in account and a model available to that account. Each conversation keeps its selection. Users can also configure API keys or a local GGUF runtime. Review, terminal, browser, and editor panels support work inside the app. General settings, models, tools, execution, connectors, and skills are contextual settings destinations.

## Capabilities and Constraints

- Preserve model configuration, provider selection, tool approval, projects, attachments, conversation history, and drafts.
- Theme is stored on this device. Permissions follow the current conversation and the existing save path.
- Browser preview must accurately explain which operations require the desktop application.
- Local inference and explicitly selected external providers have different data paths. Do not claim all processing is local.
- Fonts ship with the application and do not require external font requests.

## Brand Commitments

Use LM Code in product copy. Name the connected accounts ChatGPT and Antigravity. Use CLI names in installation and command instructions.

## Explicit exclusions

The homepage and chat composer have no response-presentation selector (`Default (auto)`, Auto, Text, Visual). The user removed it on 21 October 2026; configure response presentation in Settings only. Do not restore this control from historical plans, audits or logs.

## Open Decisions

Audience segmentation and any product-specific accessibility requirements have not been confirmed. The implementation supports keyboard focus, reduced motion, light and dark appearance, and narrow windows.
