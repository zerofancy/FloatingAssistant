package com.floatingassistant.desktop.ui

import com.floatingassistant.desktop.assets.PetAnimationState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PetInteractionTest {

    @Test
    fun `classifies top 45 percent as HEAD and bottom 55 percent as BODY`() {
        assertEquals(PetHitZone.HEAD, PetInteraction.hitZone(localY = 20f, spriteHeight = 144f))
        assertEquals(PetHitZone.HEAD, PetInteraction.hitZone(localY = 60f, spriteHeight = 144f))
        assertEquals(PetHitZone.BODY, PetInteraction.hitZone(localY = 70f, spriteHeight = 144f))
        assertEquals(PetHitZone.BODY, PetInteraction.hitZone(localY = 130f, spriteHeight = 144f))
    }

    @Test
    fun `returns distinct animations and messages for HEAD vs BODY`() {
        val head = PetInteraction.reactionFor(PetHitZone.HEAD, 0)
        val body = PetInteraction.reactionFor(PetHitZone.BODY, 0)
        assertEquals(PetAnimationState.WAVING, head.animationState)
        assertEquals(PetAnimationState.JUMPING, body.animationState)
        assertTrue(head.bubbleText.isNotBlank())
        assertTrue(body.bubbleText.isNotBlank())
        assertTrue(head.bubbleText != body.bubbleText)
    }
}
