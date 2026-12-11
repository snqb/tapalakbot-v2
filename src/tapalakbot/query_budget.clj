(ns tapalakbot.query-budget
  "Parse budget amounts and their stated currency without stripping product specifications."
  (:require [clojure.string :as str]))

(def ^:private number-form #"\d+(?:\h\d{3}(?!\d))*+(?:[.,]\d+)?")
(def ^:private scale-form #"(?:тыс(?:яч(?:а|и|у)?)?\.?|млн\.?|миллион(?:а|ов)?|[кk])")
(def ^:private currency-form #"(?:сом(?:ов|а)?|kgs|кгс|usd|доллар(?:ов|а|ы)?|\$|eur|евро|€|rub|руб(?:лей|ля|ль)?\.?|₽|kzt|тенге|cny|юан(?:ей|я|ь))")

(defn- currency-code [s]
  (when s
    (cond
      (re-matches #"\$|usd|доллар.*" s) "USD"
      (re-matches #"€|eur|евро" s) "EUR"
      (re-matches #"₽|rub|руб.*" s) "RUB"
      (re-matches #"kzt|тенге" s) "KZT"
      (re-matches #"cny|юан.*" s) "CNY"
      :else "KGS")))
(def ^:private qualifier #"(?:(?:бюджет|цена|стоимость|прайс|budget)(?:\h+(?:до|от))?|до|от|макс(?:имум)?|мин(?:имум)?|не\h+(?:более|менее))")

(defn- amount-form [capture]
  (let [part #(if capture (str "(" % ")") (str "(?:" % ")"))]
    (str "(?:" (part #"[$€₽]") "\\h*)?" (part number-form)
         "(?:\\h*" (part scale-form) ")?(?:\\h*" (part currency-form) ")?")))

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
  (let [[_ prefix n scale suffix] (re-matches amount-pattern (str/lower-case s))]
    {:n (bigdec (-> n (str/replace #"\h" "") (str/replace "," ".")))
     :scale (when scale (if (str/starts-with? scale "м") 1000000 1000))
     :currency (currency-code (or suffix prefix))}))

(def ^:private continuations
  ;; For an implicit local unit, do not consume an unknown following unit:
  ;; «до 20 кг» and «от 128 GB» belong in the original intent.
  #{nil "в" "во" "с" "со" "на" "для" "по" "от" "до" "без" "и" "или" "торг"})

(defn- bounds [^java.util.regex.Matcher m]
  (let [cue (some-> (.group m "cue") str/lower-case)
        left (some-> (or (.group m "from") (.group m "dash")) amount)
        right (amount (.group m "end"))
        following (some-> (.group m "following") str/lower-case)
        unit (or (:currency right) (:currency left))]
    (when (and (or unit (contains? continuations following))
               (or cue (.group m "from") (:currency right) (:scale right)
                   (and left (or (:currency left) (:scale left)
                                 (and (>= (:n left) 1000) (>= (:n right) 1000))))))
      (try
        (let [end (.longValueExact ^java.math.BigDecimal (* (:n right) (or (:scale right) 1)))
              ;; «25–60 тыс.» shares a scale; «500–2 тыс.» and «25 сом–60 тыс.» do not.
              scale (or (:scale left)
                        (when (and left (not (:currency left)) (<= (:n left) (:n right)))
                          (:scale right)) 1)
              start (when left (.longValueExact ^java.math.BigDecimal (* (:n left) scale)))]
          (cond
            (and (:currency left) (:currency right) (not= (:currency left) (:currency right)))
            {:mixed? true}
            (and start (> start end)) nil
            :else (cond-> (cond start {:price-min start :price-max end}
                                (and cue (re-find #"(?:от|мин(?:имум)?|менее)$" cue)) {:price-min end}
                                :else {:price-max end})
                    unit (assoc :budget-currency unit))))
        (catch ArithmeticException _ nil)))))

(defn parse [^String text]
  (let [m (re-matcher expression text)
        cleaned (StringBuilder.)]
    (loop [prices nil unit nil mixed? false qualified? false]
      (if (.find m)
        (if-let [found (bounds m)]
          (let [new-unit (:budget-currency found)]
            (.appendReplacement m cleaned " ")
            (recur (merge prices (select-keys found [:price-min :price-max]))
                   (or new-unit unit)
                   (or mixed? (:mixed? found) (and new-unit unit (not= new-unit unit)))
                   (or qualified? (.group m "cue") (.group m "from") (.group m "dash"))))
          (recur prices unit mixed? qualified?))
        (if prices
          (let [base {:query (-> (.appendTail m cleaned) str (str/replace #"\h{2,}" " ") str/trim)}]
            (if mixed? (assoc base :mixed-currencies? true)
              (cond-> (assoc base :bounds (merge {:price-min nil :price-max nil} prices))
                qualified? (assoc :qualified? true)
                unit (assoc :budget-currency unit))))
          {:query (str/trim text)})))))
