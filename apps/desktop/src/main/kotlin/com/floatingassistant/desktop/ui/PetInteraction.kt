package com.floatingassistant.desktop.ui

import com.floatingassistant.desktop.assets.PetAnimationState

enum class PetHitZone {
    HEAD,
    BODY,
}

data class PetTapReaction(
    val zone: PetHitZone,
    val animationState: PetAnimationState,
    val bubbleText: String,
    val durationMs: Long = 1000L,
)

/**
 * Classifies clicks on the pet sprite into Head (top 45%) vs Body (bottom 55%)
 * and produces light, non-intrusive reactions.
 */
object PetInteraction {
    private val headLines = listOf(
        "摸摸头~ 呼噜呼噜！",
        "被顺毛啦，元气满满~",
        "头部雷达收到信号！(双击可聊天)",
    )
    private val bodyLines = listOf(
        "戳到肚子啦~ 双击可以和我聊天哦！",
        "轻点戳，正在待命中~",
        "右键可以切换素材和偏好设置哦！",
    )

    fun hitZone(localY: Float, spriteHeight: Float): PetHitZone {
        if (spriteHeight <= 0f) return PetHitZone.BODY
        return if (localY / spriteHeight < 0.45f) PetHitZone.HEAD else PetHitZone.BODY
    }

    fun reactionFor(zone: PetHitZone, tapCount: Int): PetTapReaction = when (zone) {
        PetHitZone.HEAD -> PetTapReaction(
            zone = PetHitZone.HEAD,
            animationState = PetAnimationState.WAVING,
            bubbleText = headLines[tapCount.mod(headLines.size)],
            durationMs = 1000L,
        )
        PetHitZone.BODY -> PetTapReaction(
            zone = PetHitZone.BODY,
            animationState = PetAnimationState.JUMPING,
            bubbleText = bodyLines[tapCount.mod(bodyLines.size)],
            durationMs = 900L,
        )
    }
}
