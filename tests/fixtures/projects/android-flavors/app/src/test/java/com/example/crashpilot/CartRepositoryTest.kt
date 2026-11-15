package com.example.crashpilot

import org.junit.Assert.assertEquals
import org.junit.Test

class CartRepositoryTest {
    @Test
    fun emptyCartHasZeroItems() {
        assertEquals(0, CartRepository().items().size)
    }
}
