"""
SO2 and CH4 ANN forecast from user-uploaded data - ports
Olkaria_SO2_CH4_ANN_Analysis.ipynb (the follow-up to the CO2 paper).

How this differs from the CO2 pipeline in pipeline.py (all taken from the
notebook, none invented here):

* 7 weather drivers (temperature, wind speed, pressure, precipitation, and
  when present relative humidity, solar radiation, soil moisture) plus 7
  calendar features. The three extra drivers are optional in an upload: the
  model uses whichever are there and the results say which were used.
* No data augmentation. A clean chronological train / validation / test
  split, with a little noise added to the training windows only. So unlike
  the CO2 pipeline, the ANN's test days are genuinely unseen.
* Per-gas settings. SO2 is daily (30-step lookback, full LSTM-GRU). CH4 is
  weekly (8-step lookback, a smaller LSTM(24)-GRU(16) with stronger
  regularisation, because ~200 weekly samples overfit the big model).
* SARIMA is fitted on the dates before the ANN's test window and forecasts
  exactly the ANN's test dates, so both models are scored on the same days.
  The orders are the ones the notebook's AIC grid search chose (SO2
  (1,0,0)(0,0,0,7), CH4 (2,1,1)(1,1,0,52)); they are fixed here because the
  144-model search takes minutes.
* The ANN level is shifted by the mean (observed - predicted) over the test
  window, as in the notebook. That uses the test answers, so results say so.
* 200-day future forecast: calendar features are exact, the weather drivers
  use each calendar month's historical average (an indicative scenario).
"""

from __future__ import annotations

import logging

import numpy as np
import pandas as pd
from scipy.stats import pearsonr
from sklearn.metrics import mean_squared_error
from sklearn.preprocessing import MinMaxScaler
from statsmodels.tsa.statespace.sarimax import SARIMAX

from src.io_utils import UnreadableFileError
from src.satellite_ann.pipeline import _COLUMN_ALIASES, _norm, _parse_dates

logger = logging.getLogger(__name__)

SEED = 42
EPOCHS = 40
BATCH_SIZE = 16
LEARNING_RATE = 1e-3
FUTURE_DAYS = 200  # notebook section 9: "200 Days Ahead"

# Notebook cells 15-16 and 18.
GAS_SPECS: dict[str, dict] = {
    "SO2": dict(
        target="SO2_col_density", step="daily", lookback=30, size="full",
        train_frac=0.70, val_frac=0.15, l2=1e-4, dropout=0.3, noise=0.01, patience=8,
        order=(1, 0, 0), seasonal=(0, 0, 0, 7), future_steps=FUTURE_DAYS, min_rows=180,
    ),
    "CH4": dict(
        target="CH4_XCH4", step="weekly", lookback=8, size="light",
        train_frac=0.80, val_frac=0.10, l2=5e-3, dropout=0.4, noise=0.0, patience=12,
        order=(2, 1, 1), seasonal=(1, 1, 0, 52), future_steps=-(-FUTURE_DAYS // 7), min_rows=104,
    ),
    # H2S: daily like SO2 but lighter model (fewer well measurements than satellite column density).
    # SARIMA (1,1,1)(0,0,0,7): daily ground data is non-stationary so one difference; seasonal
    # period 7 for a weekly diurnal cycle from geothermal venting.
    "H2S": dict(
        target="h2s", step="daily", lookback=14, size="light",
        train_frac=0.70, val_frac=0.15, l2=1e-3, dropout=0.3, noise=0.01, patience=10,
        order=(1, 1, 1), seasonal=(0, 0, 0, 7), future_steps=FUTURE_DAYS, min_rows=180,
    ),
}

# Canonical driver name -> (notebook column, label shown to the user).
DRIVERS = {
    "temperature": ("temperature_C", "Temperature"),
    "ws": ("wind_speed_ms", "Wind speed"),
    "pressure": ("pressure_hPa", "Atmospheric pressure"),
    "precipitation": ("precipitation_mm", "Precipitation"),
    "humidity": ("relative_humidity_pct", "Relative humidity"),
    "solar": ("solar_radiation_MJm2", "Solar radiation"),
    "soil": ("soil_moisture_m3m3", "Soil moisture"),
}
REQUIRED_DRIVERS = ["temperature", "ws", "pressure", "precipitation"]
OPTIONAL_DRIVERS = ["humidity", "solar", "soil"]
TEMPORAL = ["day_of_week", "month", "day_of_year", "sin_day", "cos_day", "sin_week", "cos_week"]

_ALIASES = {k: set(v) for k, v in _COLUMN_ALIASES.items()}
_ALIASES["temperature"] |= {"temperaturec", "temp", "tempc", "airtemperaturec"}
_ALIASES["ws"] |= {"windspeedms", "windspeedmps", "wind"}
_ALIASES["pressure"] |= {"pressurehpa", "surfacepressurehpa"}
_ALIASES["precipitation"] |= {"precipitationmm", "totalprecipitation", "precipmm"}
_ALIASES["humidity"] = {"relativehumidity", "relativehumiditypct", "humidity", "rh", "rhpct"}
_ALIASES["solar"] = {"solarradiation", "solarradiationmjm2", "solar", "radiation", "netsolarradiation", "ssr"}
_ALIASES["soil"] = {"soilmoisture", "soilmoisturem3m3", "soilwater", "swvl1", "volumetricsoilwater"}
_TARGET_ALIASES = {
    "SO2": {"so2", "so2coldensity", "so2columndensity", "so2concentration"},
    "CH4": {"ch4", "ch4xch4", "xch4", "ch4concentration"},
    "H2S": {"h2s", "h2sconcentration", "hydrogensulfide", "hydrogensuphide"},
}


def _sig(v: float) -> float:
    """Round to 6 significant digits (SO2 column densities are ~1e-4, so
    fixed decimals would flatten them to zero)."""
    return float(f"{float(v):.6g}")


# --------------------------------------------------------------------------
# Upload normalisation
# --------------------------------------------------------------------------

def normalize_gas_upload(raw: pd.DataFrame, gas: str) -> tuple[pd.DataFrame, dict]:
    spec = GAS_SPECS[gas]
    target = spec["target"]

    lookup: dict[str, str] = {}
    for canonical, names in _ALIASES.items():
        for n in names:
            lookup[n] = canonical
    for n in _TARGET_ALIASES[gas]:
        lookup[n] = "target"
    renamed: dict = {}
    for col in raw.columns:
        key = lookup.get(_norm(col))
        if key and key not in renamed.values():
            renamed[col] = key
    df = raw.rename(columns=renamed)

    required = ["date", "target"] + REQUIRED_DRIVERS
    missing = [c for c in required if c not in df.columns]
    if missing:
        nice = {"target": f"{gas} reading ({target})"}
        raise UnreadableFileError(
            f"Uploaded file is missing column(s): {[nice.get(m, m) for m in missing]}. "
            f"Expected: date, {target}, temperature, wind speed, pressure, precipitation "
            f"(optional: relative humidity, solar radiation, soil moisture). "
            f"Found: {[str(c) for c in raw.columns]}"
        )
    used_optional = [c for c in OPTIONAL_DRIVERS if c in df.columns]
    drivers = REQUIRED_DRIVERS + used_optional
    cols = ["target"] + drivers
    df = df[["date"] + cols].copy()

    df["date"], date_order = _parse_dates(df["date"])
    bad_dates = int(df["date"].isna().sum())
    df = df.dropna(subset=["date"])
    for c in cols:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    if df["target"].notna().sum() == 0:
        raise UnreadableFileError(f"The {gas} column has no numeric values.")
    unusable = [c for c in used_optional if df[c].notna().sum() == 0]
    drivers = [d for d in drivers if d not in unusable]
    used_optional = [c for c in used_optional if c not in unusable]
    cols = ["target"] + drivers
    df = df.sort_values("date")
    if len(df) < 10:
        raise UnreadableFileError(f"Only {len(df)} usable rows found - need a time series.")

    stamps = pd.DatetimeIndex(df["date"].drop_duplicates())
    step_days = stamps.to_series().diff().dropna().median() / pd.Timedelta(days=1)

    meta: dict = {
        "source": "upload", "gas": gas, "rowsInFile": int(len(df)), "unparseableDates": bad_dates,
        "dateOrder": date_order, "detectedStep": None, "resampled": None, "filledDays": 0,
        "driversUsed": drivers, "driversMissing": [d for d in OPTIONAL_DRIVERS if d not in drivers],
        "frequency": spec["step"],
    }

    if spec["step"] == "daily":
        if step_days > 1.5:
            raise UnreadableFileError(
                f"Your {gas} data looks coarser than daily (median gap {round(step_days, 1)} days). "
                f"The {gas} model works on daily records. Please upload daily data."
            )
        if step_days < 0.99:
            meta["detectedStep"], meta["resampled"] = "sub-daily", "daily"
            grid = df.set_index("date")[cols].resample("D").mean()
        else:
            meta["detectedStep"] = "daily"
            grid = df.groupby(df["date"].dt.normalize())[cols].mean()
            grid = grid.reindex(pd.date_range(grid.index.min(), grid.index.max(), freq="D"))
    else:  # CH4: weekly, anchored on the first date like the notebook's 7D windows
        if step_days > 9:
            raise UnreadableFileError(
                f"Your CH4 data looks coarser than weekly (median gap {round(step_days)} days). "
                f"The CH4 model works on weekly records. Please upload weekly or daily data."
            )
        if step_days < 5:
            meta["detectedStep"], meta["resampled"] = "daily", "weekly"
            grid = df.set_index("date")[cols].resample("7D", origin="start").mean()
        else:
            meta["detectedStep"] = "weekly"
            grid = df.groupby(df["date"].dt.normalize())[cols].mean()
            grid = grid.reindex(pd.date_range(grid.index.min(), grid.index.max(), freq="7D"))

    missing_target = int(grid["target"].isna().sum())
    if missing_target / max(len(grid), 1) > 0.5:
        raise UnreadableFileError(
            f"{missing_target} of {len(grid)} periods have no {gas} reading (over half). "
            f"Please fill or trim the gaps and upload again."
        )
    meta["filledDays"] = missing_target
    grid["target"] = grid["target"].ffill().bfill()      # notebook cell 11
    grid[drivers] = grid[drivers].interpolate(method="time", limit_direction="both").ffill().bfill()
    if grid.isna().any().any():
        raise UnreadableFileError("Some columns have no numeric values.")

    grid.index.name = "date"
    out = grid.reset_index()
    meta["rows"] = int(len(out))
    meta["startDate"] = out["date"].iloc[0].strftime("%Y-%m-%d")
    meta["endDate"] = out["date"].iloc[-1].strftime("%Y-%m-%d")
    return out, meta


# --------------------------------------------------------------------------
# Model
# --------------------------------------------------------------------------

def _temporal(dates: pd.Series) -> pd.DataFrame:
    """Notebook cell 10 add_temporal_features (its 'sin_day' is the weekday
    cycle and its 'sin_week' is the yearly one - names kept as published)."""
    dow = dates.dt.dayofweek
    doy = dates.dt.dayofyear
    return pd.DataFrame({
        "day_of_week": dow.to_numpy(), "month": dates.dt.month.to_numpy(), "day_of_year": doy.to_numpy(),
        "sin_day": np.sin(2 * np.pi * dow / 7).to_numpy(), "cos_day": np.cos(2 * np.pi * dow / 7).to_numpy(),
        "sin_week": np.sin(2 * np.pi * doy / 365.25).to_numpy(), "cos_week": np.cos(2 * np.pi * doy / 365.25).to_numpy(),
    })


def _build_model(spec: dict, n_features: int):
    from tensorflow.keras.layers import GRU, LSTM, BatchNormalization, Dense, Dropout
    from tensorflow.keras.models import Sequential
    from tensorflow.keras.optimizers import Adam
    from tensorflow.keras.regularizers import l2

    L, reg, drop = spec["lookback"], l2(spec["l2"]), spec["dropout"]
    if spec["size"] == "full":
        layers = [
            LSTM(75, return_sequences=True, input_shape=(L, n_features), kernel_regularizer=reg),
            BatchNormalization(), Dropout(drop),
            LSTM(50, return_sequences=True, kernel_regularizer=reg),
            BatchNormalization(), Dropout(drop),
            GRU(50, kernel_regularizer=reg),
            BatchNormalization(), Dropout(drop),
            Dense(1, activation="linear"),
        ]
    else:
        layers = [
            LSTM(24, return_sequences=True, input_shape=(L, n_features), kernel_regularizer=reg),
            BatchNormalization(), Dropout(drop),
            GRU(16, kernel_regularizer=reg),
            BatchNormalization(), Dropout(drop),
            Dense(1, activation="linear"),
        ]
    model = Sequential(layers)
    model.compile(optimizer=Adam(learning_rate=LEARNING_RATE), loss="mse")
    return model


def _sarima_forecast(train: np.ndarray, steps: int, spec: dict) -> tuple[np.ndarray, bool]:
    """Fit on the pre-test series and forecast the test dates. Falls back to
    the training mean (flagged) if the fit blows up, rather than failing the
    whole run."""
    try:
        fit = SARIMAX(
            train, order=spec["order"], seasonal_order=spec["seasonal"],
            enforce_stationarity=False, enforce_invertibility=False,
        ).fit(disp=False)
        pred = np.asarray(fit.get_forecast(steps=steps).predicted_mean, dtype=float)
        if not np.isfinite(pred).all():
            raise ValueError("non-finite forecast")
        return pred, False
    except Exception:  # noqa: BLE001
        logger.exception("SARIMA fit failed; using the training mean")
        return np.full(steps, float(np.mean(train))), True


def run_gas_ann(df: pd.DataFrame, gas: str, meta: dict) -> dict:
    import tensorflow as tf
    from tensorflow.keras.callbacks import EarlyStopping, ReduceLROnPlateau

    spec = GAS_SPECS[gas]
    L = spec["lookback"]
    drivers = meta["driversUsed"]
    if len(df) < spec["min_rows"]:
        unit = "daily" if spec["step"] == "daily" else "weekly"
        raise UnreadableFileError(
            f"Your file is too short for {gas}: need at least {spec['min_rows']} {unit} records, got {len(df)}."
        )

    np.random.seed(SEED)
    tf.random.set_seed(SEED)

    feats = pd.concat([df[drivers].reset_index(drop=True), _temporal(df["date"])], axis=1)
    feat_cols = list(feats.columns)
    target = df["target"].to_numpy(dtype=float)

    correlations = []
    for d in drivers:
        x = df[d].to_numpy(dtype=float)
        if np.nanstd(x) == 0 or np.nanstd(target) == 0:
            r, p = 0.0, 1.0
        else:
            r, p = pearsonr(target, x)
        correlations.append({"feature": DRIVERS[d][1], "r": round(float(r), 4), "p": _sig(p)})

    fscaler, tscaler = MinMaxScaler(), MinMaxScaler()
    sf = fscaler.fit_transform(feats)
    st = tscaler.fit_transform(target.reshape(-1, 1)).flatten()

    X = np.array([sf[i:i + L] for i in range(len(sf) - L)])
    y = np.array([st[i + L] for i in range(len(sf) - L)])
    n = len(X)
    n_train, n_val = int(n * spec["train_frac"]), int(n * spec["val_frac"])
    X_tr, y_tr = X[:n_train], y[:n_train]
    X_va, y_va = X[n_train:n_train + n_val], y[n_train:n_train + n_val]
    X_te, y_te = X[n_train + n_val:], y[n_train + n_val:]
    if len(X_te) < 5:
        raise UnreadableFileError("Not enough data left over to test the model. Please upload a longer series.")
    if spec["noise"] > 0:
        X_tr = X_tr + np.random.default_rng(SEED).normal(0, spec["noise"], X_tr.shape)

    model = _build_model(spec, X.shape[2])
    model.fit(
        X_tr, y_tr, validation_data=(X_va, y_va), epochs=EPOCHS, batch_size=BATCH_SIZE, verbose=0,
        callbacks=[
            EarlyStopping(monitor="val_loss", patience=spec["patience"], restore_best_weights=True),
            ReduceLROnPlateau(monitor="val_loss", factor=0.5, patience=max(3, spec["patience"] // 2), min_lr=1e-6),
        ],
    )

    pred = tscaler.inverse_transform(model.predict(X_te, verbose=0).reshape(-1, 1)).flatten()
    actual = tscaler.inverse_transform(y_te.reshape(-1, 1)).flatten()
    bias_offset = float(np.mean(actual - pred))     # notebook: mean alignment on the test set
    ann = pred + bias_offset

    n_test = len(actual)
    test_dates = df["date"].iloc[-n_test:]
    train_part = target[: len(df) - n_test]
    sarima, sarima_fallback = _sarima_forecast(train_part, n_test, spec)

    # 200-day outlook: exact calendar, monthly-average weather (notebook section 9)
    step = pd.Timedelta(days=1 if spec["step"] == "daily" else 7)
    fut_dates = pd.date_range(df["date"].iloc[-1] + step, periods=spec["future_steps"], freq=step)
    clim = df.groupby(df["date"].dt.month)[drivers].mean()
    fut = pd.DataFrame({"date": fut_dates})
    for d in drivers:
        fut[d] = fut["date"].dt.month.map(clim[d]).fillna(float(df[d].mean())).to_numpy()
    fut_feats = pd.concat([fut[drivers].reset_index(drop=True), _temporal(fut["date"])], axis=1)[feat_cols]
    full = fscaler.transform(pd.concat([feats, fut_feats], ignore_index=True))
    base = len(df)
    Xf = np.array([full[t - L:t] for t in range(base, base + len(fut))])
    fut_pred = tscaler.inverse_transform(model.predict(Xf, verbose=0).reshape(-1, 1)).flatten() + bias_offset

    out_meta_eval = {
        "window": int(n_test), "annInSample": False, "annBiasCorrected": True,
        "frequency": spec["step"], "lookback": L, "driversUsed": drivers,
        "sarimaOrder": f"{spec['order']}x{spec['seasonal']}", "sarimaFallback": bool(sarima_fallback),
    }
    return {
        "timeSeries": {
            "dates": [d.strftime("%Y-%m-%d") for d in test_dates],
            "actual": [_sig(v) for v in actual],
            "ann": [_sig(v) for v in ann],
            "sarima": [_sig(v) for v in sarima],
        },
        "correlations": correlations,
        "future": {
            "dates": [d.strftime("%Y-%m-%d") for d in fut_dates],
            "values": [_sig(v) for v in fut_pred],
            "assumption": "monthly-climate",
        },
        "evaluation": out_meta_eval,
    }


def run_uploaded_gas_ann(gas: str, raw: pd.DataFrame) -> dict:
    df, meta = normalize_gas_upload(raw, gas)
    out = run_gas_ann(df, gas, meta)
    meta["annEvaluation"] = out.pop("evaluation")
    out["meta"] = meta
    return out
