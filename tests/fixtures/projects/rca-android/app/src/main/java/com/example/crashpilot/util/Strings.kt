package com.example.crashpilot.util

// Top-level functions: the compiler emits them in the file facade StringsKt.
fun mask(value: String): String = value.take(2) + "***"

fun shorten(value: String, max: Int): String = if (value.length <= max) value else value.take(max)
