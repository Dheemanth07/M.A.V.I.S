import { clampRisk } from '../utils/clampRisk.js';

/**
 * Computes an overall clinical risk score using Multi-Modal Synergistic Fusion.
 * Encapsulated as an Object-Oriented Calculator.
 */
export class RiskScoreCalculator {
    /**
     * @param {Object} allMetricEvaluations - Object of evaluated metrics
     * @param {Object} [context={}] - Behavioral and environmental context
     * @returns {number} Clamped clinical risk score [0, 100].
     */
    calculate(allMetricEvaluations = {}, context = {}) {
        let baseScore = 0;

        for (const evaluation of Object.values(allMetricEvaluations)) {
            if (!evaluation) continue;
            const v = Number(evaluation.riskContribution ?? 0);
            if (!Number.isFinite(v) || v < 0) continue;
            baseScore += v;
        }

        const tempState = allMetricEvaluations.temperature?.state?.toLowerCase() ?? '';
        const tempAlerts = allMetricEvaluations.temperature?.alerts ?? [];
        // True febrile condition: Fever or Elevated Temperature (excludes hypothermia and low temperature)
        const isFebrile = tempState.includes('fever') || tempState.includes('elevated') ||
                          tempAlerts.some(a => a.type === 'fever' || a.type === 'elevatedTemperature');

        const hrState = allMetricEvaluations.heartRate?.state?.toLowerCase() ?? '';
        const hrAlerts = allMetricEvaluations.heartRate?.alerts ?? [];
        // True tachycardia: Tachycardia or Elevated Heart Rate (excludes bradycardia and low heart rate)
        const hasTachycardia = hrState.includes('tachycardia') ||
                               hrAlerts.some(a => a.type === 'tachycardia');
        const hasCriticalTachycardia = hrState === 'tachycardia' ||
                                       hrAlerts.some(a => a.type === 'tachycardia' && a.severity === 'critical');

        const o2State = allMetricEvaluations.oxygen?.state?.toLowerCase() ?? '';
        const o2Alerts = allMetricEvaluations.oxygen?.alerts ?? [];
        // True critical hypoxia: SpO2 < 85%
        const hasCriticalHypoxia = o2State.includes('critical hypoxia') ||
                                   o2Alerts.some(a => a.type === 'severe-hypoxia');

        let synergyMultiplier = 1.0;

        // 1. Synergy: Febrile Lethargy (Fever + Zero Motion / Recumbency) -> DS18B20 + MPU6050 (temp + motion)
        if (isFebrile && (context.motion === false || context.lyingDown === true)) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.50);
        }

        // 2. Synergy: Cardiorespiratory Distress (Critical Tachycardia + Critical Hypoxia <85%) -> MAX30102 (HR + SpO2)
        if (hasCriticalTachycardia && hasCriticalHypoxia) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.40);
        }

        // 3. Synergy: Systemic Septicemia / SIRS (Fever + Tachycardia) -> DS18B20 + MAX30102 (temp + heartRate)
        if (isFebrile && hasTachycardia) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.35);
        }

        // 4. Synergy: Resting Tachycardia / Acute Pain (High HR + Zero Motion, No Fever) -> MAX30102 + MPU6050
        if (hasTachycardia && (context.motion === false || context.lyingDown === true) && !isFebrile) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.25);
        }

        // 5. Synergy: Febrile Ruminal Cessation (Fever + Dropped Rumination) -> DS18B20 + MPU6050 Gyro
        if (isFebrile && context.rumination === false) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.65);
        }

        // 6. Synergy: Neuro-Parasitic Agitation (Tachycardia + Persistent Head Shaking) -> MAX30102 + MPU6050 Gyro
        if (hasTachycardia && context.headShaking === true) {
            synergyMultiplier = Math.max(synergyMultiplier, 1.30);
        }

        let finalScore = Math.round(baseScore * synergyMultiplier);

        // 7. Herd Contagion Pressure Contribution
        if (context.herdRiskScore && context.herdRiskScore > 0) {
            finalScore += Math.round(context.herdRiskScore * 0.20);
        }

        return clampRisk(finalScore, 0, 100);
    }
}

export const riskScoreCalculator = new RiskScoreCalculator();
export const calculateRiskScore = (evaluations, context) => riskScoreCalculator.calculate(evaluations, context);
export default RiskScoreCalculator;
