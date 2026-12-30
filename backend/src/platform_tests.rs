use super::*;

const SUMMARY: &str = "/platform/summary";
const MEMBERSHIP_SALES: &str = "/platform/membership-sales";

#[tokio::test]
async fn only_the_platform_owner_can_request_the_fixed_summary() {
    let (_dir, db, merchant) = setup().await;
    let scope = Scope {
        permissions: None,
        tenant: "platform".into(),
        branch: "main".into(),
        user: "1".repeat(32),
        role: "owner".into(),
    };
    assert!(crate::support::reserved(&scope.tenant, &scope.user));
    assert!(!crate::support::can_support(&scope));
    let agent = host::routes()
        .layer(Extension(scope))
        .with_state(db.clone());
    let manager = client(&db, "platform", "main", "manager");
    for blocked in [merchant, agent, manager] {
        call(&blocked, SUMMARY, Value::Null, 403).await;
        call(&blocked, MEMBERSHIP_SALES, Value::Null, 403).await;
        call(&blocked, MEMBERSHIP_SALES, json!({"payments":[]}), 403).await;
    }
    let admin = client(&db, "platform", "main", "owner");
    call(&admin, SUMMARY, json!({}), 405).await;
    call(&admin, "/platform/summary?tenant=a", Value::Null, 400).await;
    let empty = call(&admin, SUMMARY, Value::Null, 200).await;
    assert_eq!(empty["businesses"], 0);
    assert_eq!(empty["branches"], 0);
    assert_eq!(empty["operations"]["sales"]["merchants"], 0);
    assert_eq!(empty["shops"]["total"], 0);
    assert_eq!(empty["regions"], json!([]));
    assert_eq!(empty["operations"]["cases"].as_array().unwrap().len(), 2);
    assert!(empty["operations"]["cases"][0]["avgMs"].is_null());
}

async fn payment_admin(db: &Database) -> Router {
    db.write.run(|c| {
        c.execute_batch(
            "INSERT INTO branches(tenant,id,name) VALUES ('platform','main','Sede'),('closed','main','Cerrado');
             INSERT INTO staff(tenant,id,branch,login,name,role,active,hash)
             SELECT tenant,id,id,id,'Dueño','owner',tenant<>'closed','' FROM branches;"
        )?;
        Ok(())
    }).await.unwrap();
    client(db, "platform", "main", "owner")
}

fn payment(reference: &str) -> Value {
    json!({
        "reference":reference,"tenant":"a","plan":"Pro",
        "day":"2024-02-29","gross":7900,"refunded":0
    })
}

#[tokio::test]
async fn membership_sales_are_aggregated_by_utc_day_without_leaking_or_granting_access() {
    let (_dir, db, owner) = setup().await;
    let admin = payment_admin(&db).await;
    let empty = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert!(empty["importedAt"].is_null());
    assert_eq!(empty["sales"], json!([]));
    assert_eq!(empty["trials"], json!([]));
    db.write
        .run(|c| {
            c.execute_batch(
                "INSERT INTO trial_coupons VALUES('PRIVATE','Pro','months',2,0,1,1,1,1,0);
             INSERT INTO trial_activations VALUES
              ('a','free','seller','Pro','PRIVATE',0,2,86399999,222222222),
              ('b','paid','seller','Pro',NULL,7900,1,86399999,222222222),
              ('a','next','seller','Plus',NULL,14900,1,86400000,222222222),
              ('platform','ignore','admin','Pro',NULL,7900,1,86400000,222222222),
              ('closed','ignore','admin','Pro',NULL,7900,1,86400000,222222222);",
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let mut second = payment("operator:2");
    second["tenant"] = json!("b");
    second["gross"] = json!(3950);
    second["refunded"] = json!(950);
    let mut plus = payment("operator:3");
    plus["plan"] = json!("Plus");
    plus["gross"] = json!(14900);
    let mut next = payment("operator:4");
    next["day"] = json!("2024-03-01");
    next["refunded"] = json!(7900);
    let batch = json!({"payments":[payment("operator:1"), second, plus, next]});
    let first = call(&admin, MEMBERSHIP_SALES, batch.clone(), 200).await;
    assert_eq!(first, json!({"inserted":4,"updated":0,"unchanged":0}));
    let report = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert!(report["importedAt"].as_i64().unwrap() <= report["asOf"].as_i64().unwrap());
    assert_eq!(
        report["sales"],
        json!([
            {"day":"2024-02-29","plan":"Plus","payments":1,"gross":14900,"refunded":0},
            {"day":"2024-02-29","plan":"Pro","payments":2,"gross":11850,"refunded":950},
            {"day":"2024-03-01","plan":"Pro","payments":1,"gross":7900,"refunded":7900}
        ])
    );
    assert_eq!(
        report["trials"],
        json!([
            {"day":"1970-01-01","plan":"Pro","activations":2,"due":7900,"coupons":1},
            {"day":"1970-01-02","plan":"Plus","activations":1,"due":14900,"coupons":0}
        ])
    );
    for private in ["tenant", "reference", "operator:", "PRIVATE", "seller"] {
        assert!(!report.to_string().contains(private));
    }
    let replay = call(&admin, MEMBERSHIP_SALES, batch, 200).await;
    assert_eq!(replay, json!({"inserted":0,"updated":0,"unchanged":4}));
    let same = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert_eq!(same["importedAt"], report["importedAt"]);
    assert_eq!(same["sales"], report["sales"]);
    assert_eq!(
        call(&owner, "/subscription", Value::Null, 200).await["plan"],
        "Esencial"
    );
    db.read
        .run(move |c| {
            let audit: String = c.query_row(
                "SELECT entity FROM audit_log WHERE action='membership.import' ORDER BY seq LIMIT 1",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(serde_json::from_str::<Value>(&audit)?, json!({"sandbox":true,"counts":first}));
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn membership_sales_refunds_only_grow_and_a_late_conflict_rolls_back_the_entire_batch() {
    let (_dir, db, _) = setup().await;
    let admin = payment_admin(&db).await;
    let mut p = payment("one");
    p["refunded"] = json!(250);
    call(&admin, MEMBERSHIP_SALES, json!({"payments":[p]}), 200).await;
    for (field, changed) in [
        ("refunded", json!(249)),
        ("tenant", json!("b")),
        ("day", json!("2024-02-28")),
        ("plan", json!("Plus")),
        ("gross", json!(7901)),
    ] {
        let mut invalid = p.clone();
        invalid[field] = changed;
        call(
            &admin,
            MEMBERSHIP_SALES,
            json!({"payments":[payment("two"),invalid]}),
            409,
        )
        .await;
    }
    let report = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert_eq!(report["sales"][0]["payments"], 1);
    assert_eq!(report["sales"][0]["refunded"], 250);
    db.write
        .run(|c| {
            let count: i64 = c.query_row(
                "SELECT count(*) FROM audit_log WHERE action='membership.import'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(count, 1);
            c.execute("UPDATE staff SET active=0 WHERE tenant='a'", [])?;
            Ok(())
        })
        .await
        .unwrap();
    p["refunded"] = json!(7900);
    let refund = call(&admin, MEMBERSHIP_SALES, json!({"payments":[p]}), 200).await;
    assert_eq!(refund, json!({"inserted":0,"updated":1,"unchanged":0}));
    let report = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert_eq!(report["sales"][0]["payments"], 1);
    assert_eq!(report["sales"][0]["refunded"], 7900);
}

#[tokio::test]
async fn membership_sales_validate_dates_money_merchants_and_batch_limits() {
    let (_dir, db, _) = setup().await;
    let admin = payment_admin(&db).await;
    let p = payment("one");
    let query = "/platform/membership-sales?tenant=a";
    call(&admin, query, Value::Null, 400).await;
    call(&admin, query, json!({"payments":[p]}), 400).await;
    call(
        &admin,
        MEMBERSHIP_SALES,
        json!({"payments":[p],"sandbox":false}),
        400,
    )
    .await;
    call(&admin, MEMBERSHIP_SALES, json!({"payments":[]}), 400).await;
    call(&admin, MEMBERSHIP_SALES, json!({"payments":[p,p]}), 400).await;
    for (field, bad) in [
        ("tenant", json!("missing")),
        ("tenant", json!("closed")),
        ("tenant", json!("platform")),
        ("reference", json!("")),
        ("reference", json!(" invalid")),
        ("reference", json!("x".repeat(129))),
        ("day", json!("1969-12-31")),
        ("day", json!("9999-12-31")),
        ("day", json!("2024-02-30")),
        ("day", json!("2025-02-29")),
        ("day", json!("2024-1-1")),
        ("plan", json!("Esencial")),
        ("gross", json!(0)),
        ("gross", json!(10.2)),
        ("gross", json!(100_000_001)),
        ("refunded", json!(-1)),
        ("refunded", json!(7901)),
        ("extra", json!("sensitive_info")),
        ("sandbox", json!(false)),
    ] {
        let mut invalid = p.clone();
        invalid[field] = bad;
        let body = call(&admin, MEMBERSHIP_SALES, json!({"payments":[invalid]}), 400).await;
        assert_eq!(body, json!({"error":"invalid_request"}));
    }
    let mut batch: Vec<_> = (0..251).map(|i| payment(&i.to_string())).collect();
    call(&admin, MEMBERSHIP_SALES, json!({"payments":batch}), 400).await;
    let report = call(&admin, MEMBERSHIP_SALES, Value::Null, 200).await;
    assert!(report["importedAt"].is_null());
    batch.pop();
    let ok = call(&admin, MEMBERSHIP_SALES, json!({"payments":batch}), 200).await;
    assert_eq!(ok["inserted"], 250);
}

#[tokio::test]
async fn counts_unique_merchants_current_plans_and_online_activity() {
    let (_dir, db, owner) = setup().await;
    activate(&owner, "Plus").await;
    let code = call(&owner, "/publish", json!({}), 200).await["code"].clone();
    activate(&owner, "Pro").await; // pending downgrade, still Plus
    let south = client(&db, "a", "south", "owner");
    call(&south, "/publish", json!({}), 200).await;
    let other = client(&db, "b", "north", "owner");
    activate(&other, "Plus").await;
    call(&other, "/publish", json!({}), 200).await;
    activate(&other, "Pro").await;
    db.write.run(|c| {
        c.execute_batch(
            "INSERT INTO branches(tenant,id,name) VALUES
               ('c','north','Sin tienda'),('d','north','Baja'),('platform','north','Operación');
             INSERT INTO staff(tenant,id,branch,login,name,role,active,hash)
               SELECT tenant,'admin',id,'admin','Dueño','owner',tenant<>'d','' FROM branches WHERE id='north';
             INSERT INTO staff(tenant,id,branch,login,name,role,hash)
               VALUES('a','second','south','second','Copropietario','owner','');
             INSERT INTO pos_lan(session,tenant,branch,actor,proof,box,opened,deadline,business_day)
               VALUES('session','a','south','admin',X'00','Caja',0,1,'2025-01-01');
             INSERT INTO trial_subscriptions VALUES('c','Pro',1);"
        )?;
        let now = now_ms();
        c.execute("INSERT INTO pos_sales(tenant,branch,ref,at,body,total,credited)
          VALUES('a','north','ref1',?1,'{}',2500,325),
                ('b','north','ref2',?1,'{}',1500,1500),
                ('platform','north','ref3',?1,'{}',100,0),
                ('c','north','ref4',?2,'{}',100,0),
                ('a','south','ref5',?1,'{}',825,0)",params![now,now-31*host::DAY])?;
        c.execute("INSERT INTO wallet_accounts(phone,code,name,pin_hash)
          VALUES('521234000000','buyer_1','Compradora','test')",[])?;
        c.execute("INSERT INTO support_cases VALUES('case1','a','north','stock','Caso','normal','open',1,?1,?1)", [now-60000])?;
        c.execute("INSERT INTO support_messages(case_id,actor_tenant,actor_id,request_id,sender,message,state,at)
          VALUES ('case1','platform','admin','note','internal','Privado','open',?1),
                 ('case1','platform','admin','answer','support','Respuesta','open',?2)", params![now-30000,now])?;
        c.execute("UPDATE trial_subscriptions SET until_ms=? WHERE tenant='b'", [now-1000])?;
        c.execute(
            "INSERT INTO shop_daily(code,day,visits,orders)
             SELECT code,?1,3,1 FROM branch_publications",
            [now/host::DAY],
        )?;
        // An older row can exist if inserted out of order.
        c.execute(
            "INSERT INTO shop_daily(code,day,visits,orders)
             SELECT code,?1-180,100,90 FROM branch_publications LIMIT 1",
            [now/host::DAY],
        )?;
        Ok(())
    }).await.unwrap();
    let admin = client(&db, "platform", "main", "owner");
    let data = call(&admin, SUMMARY, Value::Null, 200).await;
    // Both positive tickets belong to the same merchant across two branches.
    assert_eq!(
        data["operations"]["sales"],
        json!({"tickets":2,"net":3000,"merchants":1})
    );
    assert_eq!(data["operations"]["wallet"]["accounts"], 1);
    assert_eq!(data["operations"]["cases"][0]["avgMs"], 60000);
    assert_eq!(data["operations"]["cases"][0]["open"], 1);
    assert_eq!(data["businesses"], 3);
    assert_eq!(data["branches"], 4);
    assert_eq!(data["plans"], json!({"Esencial":1,"Pro":1,"Plus":1}));
    assert_eq!(
        data["shops"],
        json!({"total":3,"active":1,"inactive":1,"grace":1,"suspended":0,"expired":0,"unpublished":0})
    );
    let days = data["daily"].as_array().unwrap();
    assert_eq!(days.len(), 180);
    assert!(
        days.windows(2)
            .all(|d| d[0]["day"].as_str() < d[1]["day"].as_str())
    );
    for (metric, total) in [("visits", 9), ("orders", 3)] {
        assert_eq!(
            days.iter()
                .map(|v| v[metric].as_i64().unwrap())
                .sum::<i64>(),
            total
        );
    }
    assert!(data["asOf"].is_i64() && data["sandbox"] == true);
    let raw = data.to_string();
    for private in [
        "tenant",
        "Dirección secreta",
        "Café Piñón",
        code.as_str().unwrap(),
    ] {
        assert!(!raw.contains(private));
    }
}

#[tokio::test]
async fn map_suppresses_small_groups_and_counts_only_distinct_current_grants() {
    let (_dir, db, _) = setup().await;
    db.write.run(|c| {
        let notice = crate::business::map_notice().unwrap();
        c.execute_batch(
            "WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM counter WHERE n<54)
             INSERT INTO branches(tenant,id,name) SELECT 'merchant'||n,'1','Principal' FROM counter;
             INSERT INTO staff(tenant,id,branch,login,name,role,active,hash)
             SELECT tenant,'admin',id,'admin','Dueño','owner',tenant<>'merchant54',''
             FROM branches WHERE id='1';
             INSERT INTO branches(tenant,id,name) VALUES('merchant1','2','Segunda');
             INSERT INTO business_profiles(tenant,branch,business_name,address,latitude,longitude,consent_at)
             SELECT tenant,id,'Negocio','Privada',19.4326,-99.1332,1 FROM branches WHERE id IN ('1','2');"
        )?;
        // Four merchants, a duplicate branch, obsolete notices and an inactive owner.
        c.execute(
            "INSERT INTO business_map_consent
             SELECT tenant,branch,'09',1,
                 CASE WHEN tenant='merchant52' THEN 'old' ELSE ?1 END,
                 CASE WHEN tenant='merchant53' THEN 'old' ELSE ?2 END
             FROM business_profiles WHERE tenant IN
                ('merchant1','merchant2','merchant3','merchant4','merchant52','merchant53','merchant54')",
            params![notice.url, notice.controller],
        )?;
        Ok(())
    }).await.unwrap();
    let admin = client(&db, "platform", "main", "owner");
    for (count, band) in [
        (4, None),
        (5, Some("5–9")),
        (10, Some("10–24")),
        (25, Some("25–49")),
        (50, Some("50+")),
    ] {
        if count > 4 {
            db.write
                .run(move |c| {
                    let notice = crate::business::map_notice().unwrap();
                    c.execute(
                        "INSERT INTO business_map_consent
                     SELECT tenant,branch,'09',1,?1,?2 FROM business_profiles
                     WHERE branch='1' AND CAST(substr(tenant,9) AS INTEGER) BETWEEN 5 AND ?3
                     ON CONFLICT DO NOTHING",
                        params![notice.url, notice.controller, count],
                    )?;
                    Ok(())
                })
                .await
                .unwrap();
        }
        let data = call(&admin, SUMMARY, Value::Null, 200).await;
        assert_eq!(data["mapEnabled"], true);
        assert_eq!(
            data["regions"],
            match band {
                None => json!([]),
                Some(label) => json!([{"code":"09","band":label}]),
            }
        );
        let raw = data.to_string();
        // The sales section includes a merchant count, never the fixture IDs.
        for id in 1..=54 {
            assert!(!raw.contains(&format!("merchant{id}")));
        }
        for private in [
            "latitude",
            "longitude",
            "19.4326",
            "-99.1332",
            "\"merchant\"",
            "Privada",
            "example.invalid",
        ] {
            assert!(!raw.contains(private));
        }
    }
    db.write
        .run(|c| {
            c.execute(
                "DELETE FROM business_map_consent WHERE tenant='merchant1'",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let data = call(&admin, SUMMARY, Value::Null, 200).await;
    assert_eq!(data["regions"], json!([{"code":"09","band":"25–49"}]));
}
