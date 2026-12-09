(ns tapalakbot.query-budget
  "Parse whole-som budget expressions without stripping unrelated quantities."
  (:require [clojure.string :as str]))

(def ^:private number-form #"\d+(?:\h\d{3}(?!\d))*+(?:[.,]\d+)?")
(def ^:private scale-form #"(?:тыс(?:яч(?:а|и|у)?)?\.?|млн\.?|миллион(?:а|ов)?|[кk])")
(def ^:private currency-form #"(?:сом(?:ов|а)?|kgs|кгс)")
(def ^:private qualifier #"(?:(?:бюджет|цена|стоимость|прайс|budget)(?:\h+(?:до|от))?|до|от|макс(?:имум)?|мин(?:имум)?|не\h+(?:более|менее))")

(defn- amount-form [capture]
  (let [part #(if capture (str "(" % ")") (str "(?:" % ")"))]
    (str (part number-form) "(?:\\h*" (part scale-form) ")?(?:\\h*" (part currency-form) ")?")))

(def ^:private amount-pattern (re-pattern (str "(?iu)" (amount-form true))))
(def ^:private expression
  (let [q (amount-form false)]
    (re-pattern
     (str "(?iu)(?<![\\p{L}\\d_\\p{Sc}.,])(?:"
          "(?:бюджет\\h+|цена\\h+)?от\\h*(?<from>" q ")\\h+до\\h*|"
          "(?:(?<cue>" qualifier ")\\h*)?(?:(?<dash>" q ")\\h*[-–—]\\h*)?)"
          "(?<end>" q ")(?![\\p{L}\\d_]|[.,]\\d)"
          "(?=\\h*+(?<following>[\\p{L}\\p{Sc}%°]+)?)"))))

(defn- amount [s]
  (let [[_ n scale currency] (re-matches amount-pattern (str/lower-case s))]
    {:n (bigdec (-> n (str/replace #"\h" "") (str/replace "," ".")))
     :scale (when scale (if (str/starts-with? scale "м") 1000000 1000))
     :currency currency}))

(def ^:private continuations
  ;; For an implicit local unit, do not consume an unknown following unit:
  ;; «до 20 кг», «от 128 GB» and «до 500 USD» belong in the original intent.
  #{nil "в" "во" "с" "со" "на" "для" "по" "от" "до" "без" "и" "или" "торг"})

(defn- bounds [^java.util.regex.Matcher m]
  (let [cue (some-> (.group m "cue") str/lower-case)
        left (some-> (or (.group m "from") (.group m "dash")) amount)
        right (amount (.group m "end"))
        following (some-> (.group m "following") str/lower-case)]
    (when (and (or (:currency right) (contains? continuations following))
               (or cue (.group m "from") (:currency right) (:scale right)
                   (and left (or (:currency left) (:scale left)
                                 (and (>= (:n left) 1000) (>= (:n right) 1000))))))
      (try
        (let [end (.longValueExact ^java.math.BigDecimal (* (:n right) (or (:scale right) 1)))]
          (if left
            ;; «25–60 тыс.» shares a scale; «500–2 тыс.» and «25 сом–60 тыс.» do not.
            (let [scale (or (:scale left)
                            (when (and (not (:currency left)) (<= (:n left) (:n right)))
                              (:scale right)) 1)
                  start (.longValueExact ^java.math.BigDecimal (* (:n left) scale))]
              (when (<= start end) {:price-min start :price-max end}))
            (if (and cue (re-find #"(?:от|мин(?:имум)?|менее)$" cue))
              {:price-min end} {:price-max end})))
        (catch ArithmeticException _ nil)))))

(defn parse [^String text]
  (let [m (re-matcher expression text)
        cleaned (StringBuilder.)]
    (loop [prices nil]
      (if (.find m)
        (if-let [found (bounds m)]
          (do (.appendReplacement m cleaned " ")
              (recur (merge prices found)))
          (recur prices))
        (if prices
          {:query (-> (.appendTail m cleaned) str (str/replace #"\h{2,}" " ") str/trim)
           :bounds (merge {:price-min nil :price-max nil} prices)}
          {:query (str/trim text)})))))
