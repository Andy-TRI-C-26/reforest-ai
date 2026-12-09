use crate::models::{Recommendation, RestorationAction, Severity, SpeciesRecommendation, Zone};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SoilClass {
    DeepPeat,
    ModeratePeat,
    AlluvialGleysol,
    QuartzPodzol,
}

fn classify_soil(zone: &Zone) -> (SoilClass, String) {
    let label_lower = zone
        .soil_type
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let peat = zone.peat_depth_m.unwrap_or(0.0);
    let soc = zone.soil_soc_g_kg.unwrap_or(0.0);
    let clay = zone.soil_clay_pct.unwrap_or(0.0);
    let sand = zone.soil_sand_pct.unwrap_or(0.0);

    if label_lower.contains("dalam") || peat >= 3.0 || soc >= 220.0 {
        let label = zone
            .soil_type
            .clone()
            .unwrap_or_else(|| "Gambut Dalam (Histosol Fibrik/Hemik)".into());
        return (SoilClass::DeepPeat, label);
    }
    if label_lower.contains("gambut") || peat >= 0.5 || soc >= 120.0 {
        let label = zone
            .soil_type
            .clone()
            .unwrap_or_else(|| "Gambut Sedang-Dangkal (Histosol Saprik)".into());
        return (SoilClass::ModeratePeat, label);
    }
    if label_lower.contains("pasir") || label_lower.contains("podsol") || sand >= 55.0 {
        let label = zone
            .soil_type
            .clone()
            .unwrap_or_else(|| "Tanah Pasir Kuarsa / Podsol".into());
        return (SoilClass::QuartzPodzol, label);
    }
    if label_lower.contains("aluvial") || label_lower.contains("gleisol") || clay >= 35.0 {
        let label = zone
            .soil_type
            .clone()
            .unwrap_or_else(|| "Tanah Aluvial / Gleisol Rawa".into());
        return (SoilClass::AlluvialGleysol, label);
    }

    let fallback = zone
        .soil_type
        .clone()
        .unwrap_or_else(|| "Gambut Sedang-Dangkal (Histosol Saprik)".into());
    (SoilClass::ModeratePeat, fallback)
}

fn sp(latin: &str, common: &str, seedlings_per_ha: u32) -> SpeciesRecommendation {
    SpeciesRecommendation {
        latin_name: latin.into(),
        common_name: common.into(),
        seedlings_per_ha,
    }
}

pub fn recommendation(zone: &Zone) -> Recommendation {
    let (soil_class, soil_label) = classify_soil(zone);
    let severe = matches!(zone.severity, Severity::High | Severity::ModerateHigh);
    let moderate = matches!(zone.severity, Severity::ModerateLow);
    let dry_tmat = zone.water_table_cm.is_some_and(|w| w <= -40.0);
    let very_acid = zone.soil_ph.is_some_and(|ph| ph < 4.5);

    let (strategy, species) = match (soil_class, severe, moderate) {
        (SoilClass::DeepPeat, true, _) => (
            "Intervensi Hidrologi & Pionir Gambut Dalam",
            vec![
                sp("Melaleuca cajuputi", "Gelam", 500),
                sp("Combretocarpus rotundatus", "Tumih", 250),
                sp("Shorea balangeran", "Belangeran", 200),
            ],
        ),
        (SoilClass::DeepPeat, false, true) => (
            "Revegetasi Gambut Dalam & Pengayaan",
            vec![
                sp("Shorea balangeran", "Belangeran", 350),
                sp("Dyera polyphylla", "Jelutung Rawa", 250),
                sp("Gonystylus bancanus", "Ramin", 150),
            ],
        ),
        (SoilClass::DeepPeat, false, false) => (
            "Assisted Natural Regeneration (Gambut Dalam)",
            vec![
                sp("Shorea balangeran", "Belangeran", 250),
                sp("Dyera polyphylla", "Jelutung Rawa", 250),
            ],
        ),
        (SoilClass::ModeratePeat, true, _) => (
            "Intervensi Hidrologi & Stabilitas Gambut",
            vec![
                sp("Melaleuca cajuputi", "Gelam", 450),
                sp("Shorea balangeran", "Belangeran", 300),
                sp("Dyera polyphylla", "Jelutung Rawa", 150),
            ],
        ),
        (SoilClass::ModeratePeat, false, true) => (
            "Enrichment Planting Gambut",
            vec![
                sp("Shorea balangeran", "Belangeran", 350),
                sp("Dyera polyphylla", "Jelutung Rawa", 250),
                sp("Alstonia pneumatophora", "Pulai Rawa", 150),
            ],
        ),
        (SoilClass::ModeratePeat, false, false) => (
            "Assisted Natural Regeneration",
            vec![
                sp("Melaleuca cajuputi", "Gelam", 250),
                sp("Shorea balangeran", "Belangeran", 250),
            ],
        ),
        (SoilClass::AlluvialGleysol, true, _) => (
            "Rehabilitasi Rawa Aluvial & Pengendalian Genangan",
            vec![
                sp("Alstonia pneumatophora", "Pulai Rawa", 400),
                sp("Melaleuca cajuputi", "Gelam", 300),
                sp("Dyera polyphylla", "Jelutung Rawa", 200),
            ],
        ),
        (SoilClass::AlluvialGleysol, false, _) => (
            "Pengayaan Tegakan Aluvial Rawa",
            vec![
                sp("Dyera polyphylla", "Jelutung Rawa", 350),
                sp("Alstonia pneumatophora", "Pulai Rawa", 300),
            ],
        ),
        (SoilClass::QuartzPodzol, true, _) => (
            "Stabilisasi Tanah Pasir & Pionir Tahan Kekeringan",
            vec![
                sp("Combretocarpus rotundatus", "Tumih", 450),
                sp("Melaleuca cajuputi", "Gelam", 400),
            ],
        ),
        (SoilClass::QuartzPodzol, false, _) => (
            "Pengayaan Lahan Kerangas / Podsol",
            vec![
                sp("Combretocarpus rotundatus", "Tumih", 300),
                sp("Shorea balangeran", "Belangeran", 250),
            ],
        ),
    };

    let seedlings_per_ha: u32 = species.iter().map(|s| s.seedlings_per_ha).sum();

    let mut actions = Vec::new();
    let mut step = 1u8;
    if severe || dry_tmat {
        actions.push(RestorationAction {
            step,
            action: if dry_tmat {
                "Pasang sekat kanal prioritas (TMAT kritis ≤ -40 cm)".into()
            } else {
                "Pasang sekat kanal".into()
            },
            target_year: 0,
        });
        step += 1;
    } else {
        actions.push(RestorationAction {
            step,
            action: "Patroli pencegahan kebakaran & pemantauan TMAT".into(),
            target_year: 0,
        });
        step += 1;
    }

    if very_acid || matches!(soil_class, SoilClass::QuartzPodzol) {
        actions.push(RestorationAction {
            step,
            action: "Aplikasi mikoriza/mulsa organik untuk adaptasi tanah asam & miskin hara".into(),
            target_year: 0,
        });
        step += 1;
    }

    actions.push(RestorationAction {
        step,
        action: if severe {
            format!("Penanaman pionir adaptif {soil_label}")
        } else {
            format!("Penanaman pengayaan sesuai profil {soil_label}")
        },
        target_year: 1,
    });

    let ph_text = zone
        .soil_ph
        .map(|ph| format!("pH {ph:.1}"))
        .unwrap_or_else(|| "pH —".into());
    let soc_text = zone
        .soil_soc_g_kg
        .map(|soc| format!("SOC {soc:.0} g/kg"))
        .unwrap_or_else(|| "SOC —".into());
    let tmat_text = zone
        .water_table_cm
        .map(|wt| format!("TMAT {wt:.0} cm"))
        .unwrap_or_else(|| "TMAT —".into());
    let soil_suitability_note = Some(format!(
        "Profil tanah {soil_label} ({ph_text}, {soc_text}, {tmat_text}) — benih diprioritaskan untuk toleransi keasaman dan kondisi hidrologi lokal."
    ));

    Recommendation {
        zone_id: zone.id.clone(),
        strategy: strategy.into(),
        species,
        seedlings_per_ha,
        total_seedlings: (zone.area_ha * seedlings_per_ha as f64).round() as u64,
        actions,
        soil_type: Some(soil_label),
        soil_suitability_note,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::RestorationPriority;
    use geojson::{Geometry, Value as GeoValue};

    fn base_zone() -> Zone {
        Zone {
            id: "Z-TEST".into(),
            name: "Test".into(),
            geometry: Geometry::new(GeoValue::Polygon(vec![vec![
                vec![114.0, -2.3],
                vec![114.01, -2.3],
                vec![114.01, -2.31],
                vec![114.0, -2.3],
            ]])),
            area_ha: 100.0,
            nbr_pre: None,
            nbr_post: None,
            dnbr: Some(0.55),
            ndvi: None,
            peat_depth_m: Some(3.5),
            canal_distance_m: Some(150.0),
            water_table_cm: Some(-55.0),
            priority: RestorationPriority::Priority1,
            severity: Severity::ModerateHigh,
            observed_at: None,
            model_confidence: None,
            predicted_severity: None,
            pixel_count: None,
            prediction_source: None,
            model_run_id: None,
            class_share: None,
            origin: None,
            event_id: None,
            elevation_m: None,
            slope_deg: None,
            rain_post_mm: None,
            dnbr_mean: None,
            ndvi_pre_mean: None,
            ndvi_post_mean: None,
            severity_class: None,
            feature_means: None,
            class_probabilities: None,
            area_by_class_ha: None,
            last_run_id: None,
            soil_type: Some("Gambut Dalam (Histosol Fibrik/Hemik)".into()),
            soil_wrb_class: Some("Histosols".into()),
            soil_ph: Some(4.1),
            soil_soc_g_kg: Some(260.0),
            soil_clay_pct: Some(28.0),
            soil_sand_pct: Some(30.0),
            soil_source: Some("ISRIC SoilGrids v2.0".into()),
        }
    }

    #[test]
    fn deep_peat_severe_selects_tumih_gelam_belangeran() {
        let rec = recommendation(&base_zone());
        assert_eq!(rec.seedlings_per_ha, 950);
        assert!(rec.species.iter().any(|s| s.common_name == "Tumih"));
        assert!(rec.actions.iter().any(|a| a.action.contains("mikoriza")));
    }

    #[test]
    fn alluvial_soil_prioritizes_pulai_rawa() {
        let mut z = base_zone();
        z.peat_depth_m = Some(0.2);
        z.soil_soc_g_kg = Some(45.0);
        z.soil_clay_pct = Some(42.0);
        z.soil_type = Some("Tanah Aluvial / Gleisol Rawa".into());
        let rec = recommendation(&z);
        assert_eq!(rec.species[0].common_name, "Pulai Rawa");
    }
}
